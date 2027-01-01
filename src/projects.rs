use axum::Form;
use axum::extract::{Path, Query, State};
use axum::response::Redirect;
use maud::{Html, html};
use serde::Deserialize;
use sqlx::{AssertSqlSafe, Row};

use crate::access::{Actor, Created};
use crate::error::{AppError, AppResult, bad};
use crate::orgs::clean_name;
use crate::overview::STATUSES;
use crate::runs::SERVICES;
use crate::util::{now_iso, random};
use crate::{App, bulk, copies, crypto, envs, swarm, tags, ui};

fn relative(epoch: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(epoch);
    let secs = (now - epoch).max(0);
    let ago = |n: i64, one: &str| format!("{n} {one}{} ago", if n == 1 { "" } else { "s" });
    if secs < 60 {
        "just now".to_string()
    } else if secs < 3600 {
        ago(secs / 60, "minute")
    } else if secs < 86400 {
        ago(secs / 3600, "hour")
    } else if secs < 30 * 86400 {
        ago(secs / 86400, "day")
    } else if secs < 365 * 86400 {
        ago(secs / (30 * 86400), "month")
    } else {
        ago(secs / (365 * 86400), "year")
    }
}

#[derive(Deserialize)]
pub struct Filter {
    #[serde(default)]
    tag: String,
}

pub async fn list(
    State(app): State<App>,
    actor: Actor,
    Query(filter): Query<Filter>,
) -> AppResult<Html> {
    let tags = tags::all(&app, &actor.org_id).await?;
    let rows = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES}),
           activity as (select coalesce("applicationId","composeId") as sid,max("createdAt") as last_run
             from deployment where "applicationId" is not null or "composeId" is not null group by 1)
           select p."projectId", p.name, coalesce(p.description, ''),count(distinct e."environmentId"),
             array(select t."tagId" from project_tag t where t."projectId" = p."projectId"),
             count(svc.id), count(*) filter(where svc.kind='application'),
             count(*) filter(where svc.kind not in ('application','compose')),
             count(*) filter(where status='done'),count(*) filter(where status='error'),
             count(*) filter(where status='running'),coalesce(max(last_run),p."createdAt"),max(last_run) is null,
             extract(epoch from p."createdAt"::timestamptz)::bigint
           from project p left join environment e on e."projectId"=p."projectId"
             and ($5::text[] is null or e."environmentId"=any($5))
           left join svc on svc."environmentId"=e."environmentId" and ($4::text[] is null or svc.id=any($4))
           left join statuses t on t.id=svc.id left join activity on sid=svc.id
           where p."organizationId" = $1 and ($2::text[] is null or p."projectId" = any($2))
             and ($3 = '' or exists (select 1 from project_tag t where t."projectId" = p."projectId" and t."tagId" = $3)) group by p."projectId" order by p."createdAt" desc"#
    )))
    .bind(&actor.org_id)
    .bind(actor.projects())
    .bind(&filter.tag)
    .bind(actor.services())
    .bind(actor.environments())
    .fetch_all(&app.pool)
    .await?;
    Ok(ui::page(
        &actor,
        "Projects",
        html! {
            @if !tags.is_empty() {
                nav.tabs {
                    a href="/projects" aria-current=[filter.tag.is_empty().then_some("page")] { "All" }
                    @for t in &tags { a href=(format!("/projects?tag={}", t.id)) aria-current=[(t.id == filter.tag).then_some("page")] { (t.label()) } }
                }
            }
            @if rows.is_empty() {
                @if !filter.tag.is_empty() { p { "No matches for this tag. " a href="/projects" { "Clear tag" } } }
                @else { (ui::empty("folder","No projects yet",if actor.may("create_projects") {"Create a project to group services and environments."} else {"Ask an administrator for project access."})) }
            } @else {
                div.bar.browser-tools hidden {
                    strong data-count role="status" { (rows.len()) " projects" }
                    input type="search" placeholder="Search projects…" aria-label="Search projects";
                    select aria-label="Filter projects" {
                        option value="" { "All projects" }
                        option value="empty" { "Empty" }
                        option value="failed" { "With failures" }
                        option value="deploying" { "Deploying" }
                        option value="active" { "Deployed" }
                    }
                    select aria-label="Sort projects" {
                        option value="recent" { "Newest first" }
                        option value="name" { "Name (A-Z)" }
                        option value="count" { "Most services" }
                    }
                    button.quiet type="button" aria-pressed="false" { (ui::icon("layout-grid")) span { "List view" } }
                }
                div.grid.projects {
                    @for r in &rows {
                        @let (id, name): (String,String) = (r.get(0),r.get(1));
                        @let n = |i:usize|r.get::<i64,_>(i);
                        @let latest:String = r.get(11);
                        div.tile data-name=(name) data-recent=(latest) data-count=(n(5))
                            data-status=(format!("{} {} {} {}",if n(5)==0 {"empty"}else{""},if n(8)>0 {"active"}else{""},if n(9)>0 {"failed"}else{""},if n(10)>0 {"deploying"}else{""})) {
                            div.tile-head {
                                (ui::icon("folder"))
                                a href=(format!("/projects/{id}")) { (name) }
                                details.popup {
                                    summary.button.quiet aria-label=(format!("Actions for {name}")) { "•••" }
                                    div.flyout {
                                        a href=(format!("/projects/{id}")) { "Open" }
                                        a href=(format!("/projects/{id}#settings")) { "Edit project" }
                                        a href=(format!("/projects/{id}#environments")) { "Manage environments" }
                                        @if actor.may("create_projects") { a href=(format!("/projects/{id}#duplicate")) { "Duplicate" } }
                                        @if actor.may("delete_projects") { (ui::action(&format!("/projects/{id}/delete"), "Delete", Some(&format!("Delete the project {name}?")), &[])) }
                                    }
                                }
                            }
                            @if !r.get::<&str,_>(2).is_empty() { p.muted { (r.get::<&str,_>(2)) } }
                            @let own: Vec<String> = r.get(4);
                            @if !own.is_empty() { p { @for t in tags.iter().filter(|t| own.contains(&t.id)) { (t.label()) } } }
                            div.tile-foot {
                                span.muted { "Created " (relative(r.get::<i64,_>(13))) }
                                span.count { (n(5)) (if n(5) == 1 { " service" } else { " services" }) }
                            }
                        }
                    }
                }
            }
            @if actor.is_admin() { p { a href="/tags" { "Manage tags" } } }
            @if actor.may("create_projects") {
                h2 { "Create Project" }
                form method="post" action="/projects" {
                    label { "Project name" input name="name" required maxlength="100" placeholder="Storefront"; }
                    label { "Description" input name="description" maxlength="500"; }
                    label { "Initial environment" input name="initial" required maxlength="100" value="production"; }
                    button { "Create Project" }
                }
            }
        },
    ))
}

#[derive(Deserialize)]
pub struct ProjectInput {
    name: String,
    description: String,
    initial: Option<String>,
}

pub async fn create(
    State(app): State<App>,
    actor: Actor,
    Form(input): Form<ProjectInput>,
) -> AppResult<Redirect> {
    let (id, _) = insert_named(
        &app,
        &actor,
        &input.name,
        &input.description,
        input.initial.as_deref().unwrap_or("production"),
    )
    .await?;
    Ok(Redirect::to(&format!("/projects/{id}")))
}

/// Creates a project with its first environment and returns the IDs of both.
pub async fn insert(
    app: &App,
    actor: &Actor,
    name: &str,
    description: &str,
) -> AppResult<(String, String)> {
    insert_named(app, actor, name, description, "production").await
}

async fn insert_named(
    app: &App,
    actor: &Actor,
    name: &str,
    description: &str,
    initial: &str,
) -> AppResult<(String, String)> {
    let initial = clean_name(initial)?;
    let (id, environment, now) = (random(21), random(21), now_iso());
    let mut tx = app.pool.begin().await?;
    sqlx::query(
        r#"insert into project ("projectId", name, description, "createdAt", "organizationId")
           values ($1, $2, $3, $4, $5)"#,
    )
    .bind(&id)
    .bind(clean_name(name)?)
    .bind(description.trim())
    .bind(&now)
    .bind(&actor.org_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"insert into environment ("environmentId", name, "createdAt", "projectId", "isDefault")
           values ($1, $4, $2, $3, true)"#,
    )
    .bind(&environment)
    .bind(&now)
    .bind(&id)
    .bind(initial)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    actor.created(app, Created::Project, &id).await?;
    actor
        .created(app, Created::Environment, &environment)
        .await?;
    Ok((id, environment))
}

pub async fn delete(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Redirect> {
    let in_use: Option<bool> = sqlx::query_scalar(
        r#"select bool_or(
               exists(select 1 from application x where x."environmentId" = e."environmentId")
               or exists(select 1 from compose x where x."environmentId" = e."environmentId")
               or exists(select 1 from postgres x where x."environmentId" = e."environmentId")
               or exists(select 1 from mysql x where x."environmentId" = e."environmentId")
               or exists(select 1 from mariadb x where x."environmentId" = e."environmentId")
               or exists(select 1 from mongo x where x."environmentId" = e."environmentId")
               or exists(select 1 from redis x where x."environmentId" = e."environmentId")
               or exists(select 1 from libsql x where x."environmentId" = e."environmentId"))
           from project p left join environment e on e."projectId" = p."projectId"
           where p."projectId" = $1 and p."organizationId" = $2 group by p."projectId""#,
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    if in_use.unwrap_or(false) {
        return bad("This project still has applications or databases. Delete them first.");
    }
    sqlx::query(r#"delete from project where "projectId" = $1"#)
        .bind(&id)
        .execute(&app.pool)
        .await?;
    Ok(Redirect::to("/projects"))
}

#[derive(Deserialize)]
pub struct ShowQuery {
    #[serde(default)]
    environment: String,
    #[serde(default)]
    service: String,
}

pub async fn show(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
    Query(query): Query<ShowQuery>,
) -> AppResult<Html> {
    let project = sqlx::query(
        r#"select name, env, coalesce(description, '') from project where "projectId" = $1 and "organizationId" = $2"#,
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    let environments = sqlx::query(
        r#"select "environmentId", name, env, "isDefault" from environment
           where "projectId" = $1 and ($2::text[] is null or "environmentId" = any($2)) order by "createdAt""#,
    )
    .bind(&id)
    .bind(actor.environments())
    .fetch_all(&app.pool)
    .await?;
    let services = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES})
           select svc.kind, svc.id, svc.name, svc."environmentId", coalesce(t.status, ''),
             svc.id in (select "applicationId" from application where icon <> '' union all select "composeId" from compose where icon <> '')
             ,coalesce(host.name,'This server'),
             (select min(host) from domain d where d.enabled and svc.id in (d."applicationId",d."composeId")),
             (select left(max(d."createdAt"),16) from deployment d where svc.id in (d."applicationId",d."composeId")),
             info->>'sourceType',
             case info->>'sourceType'
              when 'github' then info->>'repository' when 'gitlab' then info->>'gitlabPathNamespace'
              when 'gitea' then info->>'giteaRepository' when 'bitbucket' then info->>'bitbucketRepository'
              when 'azure-devops' then info->>'azureDevopsRepository'
              when 'docker' then info->>'dockerImage'
              when 'git' then regexp_replace(split_part(info->>'customGitUrl','?',1),'^.*/','') end,
             case info->>'sourceType' when 'github' then info->>'branch' when 'gitlab' then info->>'gitlabBranch'
               when 'gitea' then info->>'giteaBranch' when 'bitbucket' then info->>'bitbucketBranch'
               when 'azure-devops' then info->>'azureDevopsBranch'
               when 'git' then info->>'customGitBranch' end,
             usage.cpu,usage.memory
           from svc
           left join application a on a."applicationId"=svc.id and svc.kind='application'
           left join compose c on c."composeId"=svc.id and svc.kind='compose'
           cross join lateral (select coalesce(to_jsonb(a),to_jsonb(c)) as info) metadata
           left join server host on host."serverId"=svc."serverId"
           left join (select distinct on (server_id,name) server_id,name,cpu,memory from opendeploy.service_load
             where at>now()-interval '5 minutes' order by server_id,name,at desc) usage
           on usage.server_id=coalesce(svc."serverId",'local') and usage.name=svc."appName"
           left join statuses t on t.id = svc.id
           join environment e on e."environmentId" = svc."environmentId"
           where e."projectId" = $1 and ($2::text[] is null or svc.id = any($2)) order by svc.name"#
    )))
    .bind(&id)
    .bind(actor.services())
    .fetch_all(&app.pool)
    .await?;
    let of_environment = |id: &str| -> Vec<bulk::Row> {
        let own = services.iter().filter(|s| s.get::<&str, _>(3) == id);
        own.map(|s| bulk::Row {
            kind: s.get(0),
            id: s.get(1),
            name: s.get(2),
            status: s.get(4),
            icon: s.get(5),
            server: s.get(6),
            domain: s.get(7),
            deployed: s.get(8),
            source: s.get(9),
            repo: s.get(10),
            branch: s.get(11),
            cpu: s.get(12),
            memory: s.get(13),
        })
        .collect()
    };
    let selected_id = if environments
        .iter()
        .any(|e| e.get::<&str, _>(0) == query.environment.as_str())
    {
        query.environment.clone()
    } else {
        environments
            .iter()
            .find(|e| e.get::<bool, _>(3))
            .or_else(|| environments.first())
            .map(|e| e.get::<String, _>(0))
            .unwrap_or_default()
    };
    let selected_environments: Vec<_> = environments
        .iter()
        .filter(|e| e.get::<&str, _>(0) == selected_id.as_str())
        .collect();
    let selected_rows = of_environment(&selected_id);
    let project_name: String = project.get(0);
    let selected_name = selected_environments
        .first()
        .map(|e| e.get::<String, _>(1))
        .unwrap_or_default();
    let mut server_names: Vec<String> = Vec::new();
    for r in &selected_rows {
        if !server_names.contains(&r.server) {
            server_names.push(r.server.clone());
        }
    }
    server_names.sort();
    let drawer_service = selected_rows.iter().find(|s| s.id == query.service);
    let tags = tags::all(&app, &actor.org_id).await?;
    let own_tags = tags::of_project(&app, &id).await?;
    let mut scopes = vec![(
        String::new(),
        "Shared by the whole project".to_string(),
        swarm::decrypt(project.get(1))?,
    )];
    for e in &environments {
        let name: String = e.get(1);
        scopes.push((
            e.get(0),
            format!("Shared in {name}"),
            swarm::decrypt(e.get(2))?,
        ));
    }
    Ok(ui::page(
        &actor,
        project.get(0),
        html! {
            @if !selected_name.is_empty() { p.muted { (selected_name.as_str()) " environment" } }
            div.bar {
                div.bar.project-head {
                    (ui::icon("folder"))
                    strong.project-name { (project_name.as_str()) }
                    form.inline.env-switch method="get" action=(format!("/projects/{id}")) {
                        label.switcher { select.env-switch data-environment name="environment" aria-label="Environment" {
                            @for e in &environments {
                                @let (eid, name): (String, String) = (e.get(0), e.get(1));
                                option value=(eid) selected[eid == selected_id] { (name) }
                            }
                        } }
                        noscript { button { "Switch" } }
                    }
                }
                a.button.quiet href="#settings" { "Project Environment" }
            }
            @for e in &selected_environments {
                @let (eid, name): (String, String) = (e.get(0), e.get(1));
                @let rows = of_environment(&eid);
                section.card data-environment-id=(eid) {
                @if actor.may("create_services") {
                    div.bar {
                        span aria-hidden="true" {}
                        details.popup {
                            summary.button { (ui::icon("plus")) "Create Service" }
                            div.flyout {
                                @for (url,label) in [("applications","Application"),("databases","Database"),("compose","Docker Compose"),("applications?source=docker","Docker Image"),("templates","Template"),("deploy","Deploy Git Repository")] {
                                    @let separator = if url.contains('?') {'&'} else {'?'};
                                    a href=(format!("/{url}{separator}environment={eid}#new")) { (label) }
                                }
                            }
                        }
                    }
                }
                @if !rows.is_empty() {
                    div.bar.services-tools {
                        label.check { input type="checkbox" data-select-all; "Select All" }
                        button.quiet type="submit" form=(format!("bulk-{}", rows[0].id)) { "Bulk Actions" }
                        input type="search" placeholder="Filter services..." aria-label="Filter services" data-filter-services;
                        select data-sort-services aria-label="Sort services" {
                            option value="lastDeploy-desc" selected { "Recently deployed" }
                            option value="name-asc" { "Name A-Z" }
                            option value="createdAt-asc" { "Oldest" }
                            option value="createdAt-desc" { "Newest" }
                        }
                        select data-filter-kind aria-label="Select types" {
                            option value="" selected { "All types" }
                            @for (value, label) in [("application","Application"),("compose","Compose"),("database","Database"),("postgres","PostgreSQL"),("mariadb","MariaDB"),("mongo","MongoDB"),("mysql","MySQL"),("redis","Redis"),("libsql","Libsql")] { option value=(value) { (label) } }
                        }
                        select data-filter-server aria-label="All servers" {
                            option value="" selected { "All servers" }
                            @for server in &server_names { option value=(server) { (server) } }
                        }
                    }
                    (bulk::list(&actor, &id, &rows))
                } @else if actor.may("create_services") {
                    div.canvas-empty {
                        (ui::icon("rocket"))
                        p.muted { "No services added yet. Click on Create Service." }
                    }
                } @else {
                    p.muted { "Nothing here yet." }
                }
                @if rows.is_empty() && !e.get::<bool, _>(3) && actor.may("delete_environments") {
                    (ui::action(&format!("/projects/{id}/environments/delete"), "Delete environment", Some(&format!("Delete the environment {name}?")), &[("id", &eid)]))
                }
                }
            }
            @if let Some(s) = drawer_service {
                @let url = service_url(&s.kind, s.id.clone());
                aside.drawer aria-label="Service details" {
                    header {
                        h3 { (s.name) }
                        p.muted { (s.kind) }
                        (ui::badge(&s.status))
                        a data-drawer-close href=(format!("/projects/{id}?environment={selected_id}")) { "Close" }
                    }
                    div.actions {
                        a.button.quiet href=(url) { "Open service" }
                        a.button.quiet href=(format!("{url}/logs")) { "Logs" }
                        a.button.quiet href=(format!("{url}/monitoring")) { "Monitoring" }
                        a.button.quiet href=(format!("{url}#environment")) { "Environment" }
                    }
                }
            }
            div #environments {
            h2 { "Manage environments" }
            @for e in &environments { @if !e.get::<bool, _>(3) || actor.may("create_environments") { (copies::environment_forms(&actor, &id, e.get(0), e.get(1), e.get(3))) } }
            @if actor.may("create_environments") {
                details {
                    summary { "New environment" }
                    form method="post" action=(format!("/projects/{id}/environments")) {
                        label { "Name" input name="name" required maxlength="100" placeholder="staging"; }
                        button { "Create environment" }
                    }
                }
            }
            }
            @if !tags.is_empty() {
                h2 { "Tags" }
                form method="post" action=(format!("/projects/{id}/tags")) {
                    @for t in &tags { label.check { input type="checkbox" name="tag" value=(t.id) checked[own_tags.contains(&t.id)]; (t.label()) } }
                    button { "Save tags" }
                }
            }
            h2 { "Variables" }
            p.muted { "Services use these as ${{project.NAME}} and ${{environment.NAME}}. Changes take effect when a service is deployed again." }
            @for (scope, title, env) in &scopes {
                h3 { (title) }
                form method="post" action=(format!("/projects/{id}/env")) {
                    input type="hidden" name="environment" value=(scope);
                    label { "One NAME=value per line" textarea name="env" spellcheck="false" autocomplete="off" { "\n" (env) } }
                    button { "Save variables" }
                }
            }
            (copies::project_forms(&actor, &id, project.get(0), project.get(2)))
        },
    ))
}

#[derive(Deserialize)]
pub struct EnvInput {
    environment: String,
    env: String,
}

pub async fn save_env(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
    Form(input): Form<EnvInput>,
) -> AppResult<Redirect> {
    if !input.environment.is_empty()
        && actor
            .environments()
            .is_some_and(|e| !e.contains(&input.environment))
    {
        return Err(AppError::NotFound);
    }
    let text = input.env.replace('\r', "");
    if !text.trim().is_empty() && envs::parse(&text).is_empty() {
        return bad("Write each variable as NAME=value.");
    }
    let changed = if input.environment.is_empty() {
        sqlx::query(
            r#"update project set env = $1 where "projectId" = $2 and "organizationId" = $3"#,
        )
    } else {
        sqlx::query(
            r#"update environment e set env = $1 from project p
               where p."projectId" = e."projectId" and p."projectId" = $2 and p."organizationId" = $3
                 and e."environmentId" = $4"#,
        )
    };
    let mut query = changed
        .bind(crypto::encrypt(&text))
        .bind(&id)
        .bind(&actor.org_id);
    if !input.environment.is_empty() {
        query = query.bind(&input.environment);
    }
    if query.execute(&app.pool).await?.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Redirect::to(&format!("/projects/{id}")))
}

pub fn service_url(kind: &str, id: String) -> String {
    match kind {
        "application" => format!("/applications/{id}"),
        "compose" => format!("/compose/{id}"),
        _ => format!("/databases/{kind}/{id}"),
    }
}

#[derive(Deserialize)]
pub struct EnvironmentInput {
    name: String,
}

pub async fn create_environment(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
    Form(input): Form<EnvironmentInput>,
) -> AppResult<Redirect> {
    let environment = random(21);
    let created = sqlx::query(
        r#"insert into environment ("environmentId", name, "createdAt", "projectId", "isDefault")
           select $1, $2, $3, "projectId", false from project where "projectId" = $4 and "organizationId" = $5"#,
    )
    .bind(&environment)
    .bind(clean_name(&input.name)?)
    .bind(now_iso())
    .bind(&id)
    .bind(&actor.org_id)
    .execute(&app.pool)
    .await?;
    if created.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    actor
        .created(&app, Created::Environment, &environment)
        .await?;
    Ok(Redirect::to(&format!(
        "/projects/{id}?environment={environment}"
    )))
}

#[derive(Deserialize)]
pub struct EnvironmentId {
    id: String,
}

pub async fn delete_environment(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
    Form(input): Form<EnvironmentId>,
) -> AppResult<Redirect> {
    if actor.environments().is_some_and(|e| !e.contains(&input.id)) {
        return Err(AppError::NotFound);
    }
    let deleted = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}) delete from environment e using project p
           where p."projectId" = e."projectId" and p."projectId" = $1 and p."organizationId" = $2 and e."environmentId" = $3
             and not e."isDefault" and not exists (select 1 from svc where svc."environmentId" = e."environmentId")"#
    )))
    .bind(&id)
    .bind(&actor.org_id)
    .bind(&input.id)
    .execute(&app.pool)
    .await?;
    if deleted.rows_affected() == 0 {
        return bad(
            "Only an empty environment that is not the project's first one can be deleted.",
        );
    }
    Ok(Redirect::to(&format!("/projects/{id}")))
}
