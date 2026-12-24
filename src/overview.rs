//! All services, backups and domains of an organization, each on one page.

use axum::extract::{Query, State};
use maud::{Html, html};
use serde::Deserialize;
use serde_json::Value;
use sqlx::{AssertSqlSafe, Row};

use crate::access::Actor;
use crate::error::AppResult;
use crate::projects::service_url;
use crate::runs::{SERVICES, next_run};
use crate::{App, ui};

#[derive(Deserialize)]
pub struct Filter {
    #[serde(default)]
    view: String,
    #[serde(default)]
    q: String,
    #[serde(default)]
    project: String,
    #[serde(default, rename = "type")]
    ty: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    server: String,
    #[serde(default)]
    sort: String,
}

/// All statuses, because the list of services does not hold them.
pub const STATUSES: &str = r#"
    select "applicationId" as id, "applicationStatus"::text as status from application
    union all select "composeId", "composeStatus"::text from compose
    union all select "postgresId", "applicationStatus"::text from postgres
    union all select "mysqlId", "applicationStatus"::text from mysql
    union all select "mariadbId", "applicationStatus"::text from mariadb
    union all select "mongoId", "applicationStatus"::text from mongo
    union all select "redisId", "applicationStatus"::text from redis
    union all select "libsqlId", "applicationStatus"::text from libsql"#;

fn time(text: Option<String>) -> String {
    text.map(|t| t.replace('T', " ")).unwrap_or_default()
}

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

fn services_sql() -> String {
    format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES})
           select * from (select svc.kind as type, svc.id, svc.name, p."projectId", p.name as "projectName", e.name as "environmentName",
             coalesce(s.name, 'This server') as "serverName", coalesce(t.status, '') as status,
             (select left(max(d."createdAt"), 16) from deployment d where d."applicationId" = svc.id or d."composeId" = svc.id) as "deployedAt",
             extract(epoch from (select min(x.created) from (
               select "createdAt" as created from application where "applicationId" = svc.id
               union all select "createdAt" from compose where "composeId" = svc.id
               union all select "createdAt" from postgres where "postgresId" = svc.id
               union all select "createdAt" from mysql where "mysqlId" = svc.id
               union all select "createdAt" from mariadb where "mariadbId" = svc.id
               union all select "createdAt" from mongo where "mongoId" = svc.id
               union all select "createdAt" from redis where "redisId" = svc.id
               union all select "createdAt" from libsql where "libsqlId" = svc.id
             ) x)::timestamptz)::bigint as "createdEpoch"
           from svc join environment e on e."environmentId" = svc."environmentId" join project p on p."projectId" = e."projectId"
             join statuses t on t.id = svc.id left join server s on s."serverId" = svc."serverId"
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
             and concat_ws(' ', svc.kind, svc.name, svc."appName", p.name, e.name, coalesce(s.name, 'This server'), t.status) ilike $3
             and ($4 = '' or p.name = $4)
             and ($5 = '' or svc.kind = $5 or ($5 = 'database' and svc.kind not in ('application', 'compose')))
             and ($6 = '' or coalesce(t.status, '') = $6 or ($6 = 'idle' and coalesce(t.status, '') = ''))
             and ($7 = '' or coalesce(s.name, 'This server') = $7)
           ) ranked
           order by case when $8 = 'name' then lower(name) end asc nulls last,
             case when $8 = 'created' then "createdEpoch" end desc nulls last,
             case when $8 = 'recent' then "deployedAt" end desc nulls last,
             lower(name)"#
    )
}

fn backups_sql() -> String {
    format!(
        r#"with svc as ({SERVICES}), plans as (
             select 'backups' as page, b."backupId" as id, b.schedule, 'UTC' as zone, b.enabled, b.database as what, b."destinationId",
               coalesce(b."composeId", b."postgresId", b."mysqlId", b."mariadbId", b."mongoId", b."libsqlId") as owner from backup b
             union all
             select 'volume-backups', v."volumeBackupId", v."cronExpression", 'UTC', coalesce(v.enabled, false), v."volumeName", v."destinationId",
               coalesce(v."applicationId", v."composeId", v."postgresId", v."mysqlId", v."mariadbId", v."mongoId", v."redisId", v."libsqlId") from volume_backup v)
           select x.page, x.id, x.schedule, x.zone, x.enabled, x.what, d.name as "destinationName", svc.kind as type, svc.id as "serviceId",
             svc.name as "serviceName", run.status as "lastStatus", run.at as "lastRun"
           from plans x join svc on svc.id = x.owner join destination d on d."destinationId" = x."destinationId"
             left join lateral (select status::text as status, left("createdAt", 16) as at from deployment r
               where r."backupId" = x.id or r."volumeBackupId" = x.id order by r."createdAt" desc limit 1) run on true
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
             and concat_ws(' ', x.what, d.name, svc.kind, svc.name, run.status) ilike $3
           order by (run.status = 'error') desc nulls last, lower(svc.name), x.what"#
    )
}

fn domains_sql() -> String {
    format!(
        r#"with svc as ({SERVICES})
           select d.host, coalesce(d.path, '/') as path, d.https, d.enabled, svc.kind as type, svc.id as "serviceId", svc.name as "serviceName",
             coalesce(d."serviceName", '') as "composeService", coalesce(d.port, 80) as port, coalesce(s.name, 'This server') as "serverName"
           from domain d join svc on svc.id = coalesce(d."applicationId", d."composeId") left join server s on s."serverId" = svc."serverId"
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
             and concat_ws(' ', d.host, d.path, svc.kind, svc.name, d."serviceName", coalesce(s.name, 'This server')) ilike $3
           order by d.host, d.path"#
    )
}

/// The pattern that finds this text anywhere.
pub fn like(search: &str) -> String {
    let escaped = search
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

/// The same lists for the public API.
pub async fn json(app: &App, actor: &Actor, view: &str, search: &str) -> AppResult<Value> {
    if matches!(view, "backups" | "domains") {
        let sql = if view == "backups" {
            backups_sql()
        } else {
            domains_sql()
        };
        Ok(sqlx::query_scalar(AssertSqlSafe(format!(
            "select coalesce(jsonb_agg(to_jsonb(r)), '[]') from ({sql}) r"
        )))
        .bind(&actor.org_id)
        .bind(actor.services())
        .bind(like(search))
        .fetch_one(&app.pool)
        .await?)
    } else {
        let sql = services_sql();
        Ok(sqlx::query_scalar(AssertSqlSafe(format!(
            "select coalesce(jsonb_agg(to_jsonb(r)), '[]') from ({sql}) r"
        )))
        .bind(&actor.org_id)
        .bind(actor.services())
        .bind(like(search))
        .bind("")
        .bind("")
        .bind("")
        .bind("")
        .bind("recent")
        .fetch_one(&app.pool)
        .await?)
    }
}

async fn services(app: &App, actor: &Actor, f: &Filter) -> AppResult<Html> {
    let sort = match f.sort.as_str() {
        s @ ("name" | "created") => s,
        _ => "recent",
    };
    let rows = sqlx::query(AssertSqlSafe(services_sql()))
        .bind(&actor.org_id)
        .bind(actor.services())
        .bind(like(f.q.trim()))
        .bind(&f.project)
        .bind(&f.ty)
        .bind(&f.status)
        .bind(&f.server)
        .bind(sort)
        .fetch_all(&app.pool)
        .await?;
    let text = |i: usize, r: &sqlx::postgres::PgRow| r.get::<String, _>(i);
    Ok(ui::table(
        &[
            "Service",
            "Type",
            "Status",
            "Server",
            "Created",
            "Last Deploy",
        ],
        html! {
            @for r in &rows {
                @let status = text(7, r);
                @let dot = if status.is_empty() { "idle" } else { status.as_str() };
                tr {
                    td {
                        (ui::icon(match text(0, r).as_str() { "application" => "globe", "compose" => "layers", _ => "database" }))
                        a href=(service_url(&text(0, r), text(1, r))) { (text(2, r)) }
                        span.sub { a href=(format!("/projects/{}", text(3, r))) { (text(4, r)) } " / " (text(5, r)) }
                    }
                    td.muted { (text(0, r)) }
                    td { span class=(format!("dot {dot}")) aria-hidden="true" {} span.sr-only { (status) } }
                    td.muted { (ui::icon("server")) " " (text(6, r)) }
                    td.muted { @match r.get::<Option<i64>, _>(9) {
                        Some(epoch) => (relative(epoch)),
                        None => "—",
                    } }
                    td.muted { (time(r.get(8))) }
                }
            }
        },
    ))
}

async fn backups(app: &App, actor: &Actor, like: &str) -> AppResult<Html> {
    let rows = sqlx::query(AssertSqlSafe(backups_sql()))
        .bind(&actor.org_id)
        .bind(actor.services())
        .bind(like)
        .fetch_all(&app.pool)
        .await?;
    let text = |i: usize, r: &sqlx::postgres::PgRow| r.get::<String, _>(i);
    Ok(ui::table(
        &["Data", "Service", "Storage", "Last run (UTC)", "Next run"],
        html! {
            @for r in &rows { tr {
                td { a href=(format!("/{}/{}", text(0, r), text(1, r))) { (text(5, r)) } }
                td { a href=(service_url(&text(7, r), text(8, r))) { (text(9, r)) } }
                td { (text(6, r)) }
                td { @match r.get::<Option<String>, _>(10) {
                    Some(status) => { (ui::badge(&status)) " " (time(r.get(11))) }
                    None => "Never",
                } }
                td { (next_run(&text(2, r), &text(3, r), r.get(4))) }
            } }
        },
    ))
}

async fn domains(app: &App, actor: &Actor, like: &str) -> AppResult<Html> {
    let rows = sqlx::query(AssertSqlSafe(domains_sql()))
        .bind(&actor.org_id)
        .bind(actor.services())
        .bind(like)
        .fetch_all(&app.pool)
        .await?;
    let text = |i: usize, r: &sqlx::postgres::PgRow| r.get::<String, _>(i);
    Ok(ui::table(
        &["Address", "Service", "Port", "Server", ""],
        html! {
            @for r in &rows {
                @let address = format!("{}://{}{}", if r.get(2) { "https" } else { "http" }, text(0, r), text(1, r));
                tr {
                    td { a href=(address) rel="noreferrer" target="_blank" { (address) } }
                    td { a href=(service_url(&text(4, r), text(5, r))) { (text(6, r)) } @if !text(7, r).is_empty() { " (" (text(7, r)) ")" } }
                    td { (r.get::<i32, _>(8)) }
                    td { (text(9, r)) }
                    td { @if !r.get::<bool, _>(3) { (ui::badge("off")) } }
                }
            }
        },
    ))
}

pub async fn show(
    State(app): State<App>,
    actor: Actor,
    Query(f): Query<Filter>,
) -> AppResult<Html> {
    let search = f.q.trim();
    let like = like(search);
    let view = match f.view.as_str() {
        v @ ("backups" | "domains") => v,
        _ => "services",
    };
    let projects: Vec<String> = sqlx::query_scalar(
        r#"select distinct p.name from project p where p."organizationId" = $1
             and ($2::text[] is null or p."projectId" = any($2)) order by p.name"#,
    )
    .bind(&actor.org_id)
    .bind(actor.projects())
    .fetch_all(&app.pool)
    .await?;
    let servers: Vec<String> = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}) select distinct coalesce(s.name, 'This server') from svc
             left join server s on s."serverId" = svc."serverId"
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2)) order by 1"#
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .fetch_all(&app.pool)
    .await?;
    let table = match view {
        "backups" => backups(&app, &actor, &like).await?,
        "domains" => domains(&app, &actor, &like).await?,
        _ => services(&app, &actor, &f).await?,
    };
    Ok(ui::page(
        &actor,
        "Overview",
        html! {
            nav.tabs {
                @for (id, label) in [("services", "Services"), ("backups", "Backups"), ("domains", "Domains")] {
                    a href=(format!("/overview?view={id}")) aria-current=[(view == id).then_some("page")] { (label) }
                }
                a href="/jobs" { "Deployments" }
            }
            form.filter method="get" action="/overview" {
                input type="hidden" name="view" value=(view);
                label { (ui::icon("search")) input name="q" type="search" placeholder="Filter services..." aria-label="Search" value=(search); }
                label { "Project" select name="project" data-autosubmit {
                    option value="" selected[f.project.is_empty()] { "All projects" }
                    @for name in &projects { option value=(name) selected[*name == f.project] { (name) } }
                } }
                label { "Type" select name="type" data-autosubmit {
                    option value="" selected[f.ty.is_empty()] { "All types" }
                    option value="application" selected[f.ty == "application"] { "Application" }
                    option value="compose" selected[f.ty == "compose"] { "Compose" }
                    option value="database" selected[f.ty == "database"] { "Database" }
                } }
                label { "Status" select name="status" data-autosubmit {
                    option value="" selected[f.status.is_empty()] { "All statuses" }
                    option value="done" selected[f.status == "done"] { "Done" }
                    option value="running" selected[f.status == "running"] { "Running" }
                    option value="error" selected[f.status == "error"] { "Error" }
                    option value="idle" selected[f.status == "idle"] { "Idle" }
                } }
                label { "Server" select name="server" data-autosubmit {
                    option value="" selected[f.server.is_empty()] { "All servers" }
                    @for name in &servers { option value=(name) selected[*name == f.server] { (name) } }
                } }
                label { "Sort" select name="sort" data-autosubmit {
                    option value="recent" selected[f.sort != "name" && f.sort != "created"] { "Recently deployed" }
                    option value="name" selected[f.sort == "name"] { "Name" }
                    option value="created" selected[f.sort == "created"] { "Recently created" }
                } }
                button.quiet { "Search" }
            }
            (table)
        },
    ))
}
