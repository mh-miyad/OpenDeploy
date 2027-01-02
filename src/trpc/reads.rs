//! Reads whose answer the interface needs in its own shape.

use serde_json::{Map, Value, json};
use sqlx::AssertSqlSafe;

use super::shape::{self, SERVICES, Table, find, many, one, only, pick};
use super::{details, environment as canvas, machine, overview};
use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::monitor::history;
use crate::{App, swarm};

const GIT: [(&str, &str, &Table); 5] = [
    ("github", "githubId", &shape::GITHUB),
    ("gitlab", "gitlabId", &shape::GITLAB),
    ("gitea", "giteaId", &shape::GITEA),
    ("bitbucket", "bitbucketId", &shape::BITBUCKET),
    ("azureDevops", "azureDevopsId", &shape::AZURE),
];

pub async fn run(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Option<Value>> {
    let (area, action) = name.split_once('.').ok_or(AppError::NotFound)?;
    let id = |field: &str| i.text(field);
    if area == "serverSecurity" {
        return crate::server_security::read(app, actor, action, &i.text("serverId")).await;
    }
    Ok(Some(match (area, action) {
        ("organization", "signInCompliance") => crate::sign_in::compliance(app, actor).await?,
        ("project", "all") => projects(app, actor).await?,
        ("project", "one") => project(app, actor, &id("projectId")).await?,
        ("project", "allForPermissions") => {
            api::allow(actor, name, "", i)?;
            project_tree(app, actor).await?
        }
        ("project", "onboardingStatus") => onboarding(app, actor).await?,
        ("notification", "all") => {
            api::allow(actor, name, "", i)?;
            crate::notify::for_interface(app, &actor.org_id)
                .await?
                .into()
        }
        ("notification", "one") => {
            api::allow(actor, name, "", i)?;
            let wanted = id("notificationId");
            let all = crate::notify::for_interface(app, &actor.org_id).await?;
            all.into_iter()
                .find(|n| n["notificationId"] == wanted.as_str())
                .ok_or(AppError::NotFound)?
        }
        ("gitea", "getGiteaUrl") => gitea_url(app, actor, &id("giteaId")).await?,
        ("environment", "one") => environment(app, actor, &id("environmentId")).await?,
        ("environment", "connections") => {
            canvas::connections(app, actor, &id("environmentId")).await?
        }
        ("environment", "usage") => canvas::usage(app, actor, &id("environmentId")).await?,
        ("environment", "volumeSizes") => {
            canvas::volume_sizes(app, actor, &id("environmentId")).await?
        }
        ("environment", "byProjectId") => environments_of(app, actor, &id("projectId")).await?,
        ("agents", _) => crate::agents::read(app, actor, action, i).await?,
        ("serverCare", "status") => crate::care::status(app, actor, &i.server()).await?,
        ("sandbox", "templates" | "list" | "one" | "readFile" | "listFiles") => {
            crate::sandbox::read(app, actor, action, i).await?
        }
        ("application", "one") => application(app, actor, &id("applicationId")).await?,
        ("application", "highAvailabilityStatus" | "highAvailabilityReplicas") => {
            crate::high_availability::read(app, actor, action, i).await?
        }
        ("compose", "databaseLinks") => crate::database_links::read(app, actor, i).await?,
        ("compose", "one") => compose(app, actor, &id("composeId")).await?,
        ("postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql", "one") => {
            let table = shape::service(area).ok_or(AppError::NotFound)?;
            database(app, actor, table, &id(table.id)).await?
        }
        ("deployment", _) => match deployments(app, actor, action, i).await? {
            Some(rows) => rows,
            None => return Ok(None),
        },
        ("previewDeployment", "all") => previews(app, actor, &id("applicationId")).await?,
        ("schedule", "list") => schedules(app, actor, &id("id"), &id("scheduleType")).await?,
        ("volumeBackups", "list") => {
            volume_backups(app, actor, &id("id"), &id("volumeBackupType")).await?
        }
        ("destination", "backupOptions" | "volumeBackupOptions") => {
            let rows = of_organization(app, actor, &shape::DESTINATION).await?;
            rows.iter()
                .map(|d| pick(d, &["destinationId", "name", "encryptionEnabled"]))
                .collect()
        }
        ("server", _) => match servers(app, actor, action, i).await? {
            Some(rows) => rows,
            None => return Ok(None),
        },
        ("user", _) => match user(app, actor, action, i).await? {
            Some(value) => value,
            None => return Ok(None),
        },
        ("organization", _) => match organization(app, actor, action, i).await? {
            Some(value) => value,
            None => return Ok(None),
        },
        ("gitProvider", "getAll") => git_providers(app, actor).await?,
        ("github", "setupState") => crate::git::github_state(actor, &i.text("githubUrl"))?.into(),
        ("gitProvider", "allForPermissions") => json!([]),
        ("mcp", "settings") => crate::mcp::settings(app).await?,
        ("mcp", "connections") => crate::mcp::connections(app, &actor.id).await?,
        ("mcp", "client") => crate::mcp::client(app, &i.text("clientId")).await?,
        ("mcp", "status") => json!({
            "enabled": crate::mcp::is_on(app).await?,
            "canToggle": crate::self_backup::owner_only(actor).is_ok(),
        }),
        ("files", _) => crate::files::explorer::reads(app, actor, action, i).await?,
        ("dokploy", "status") => crate::dokploy::status(app, actor).await?,
        ("settings", "getReleaseTag") => "latest".into(),
        ("customRole", "all") => json!([]),
        ("ownershipTransfer", "recipients") => crate::ownership::recipients(app, actor).await?,
        ("ownershipTransfer", "incoming") => crate::ownership::incoming(app, actor).await?,
        ("ownershipTransfer", "status") => crate::ownership::status(app, actor).await?,
        ("licenseKey", "haveValidLicenseKey") => false.into(),
        ("license", "state") => crate::license::state(app).await?,
        ("stripe", "canCreateMoreServers") => true.into(),
        ("stripe", "hasChatSupport") => false.into(),
        ("sensitiveAction", "methods") => verification_methods(app, actor).await?,
        ("overview", view) => return overview::run(app, actor, view).await,
        _ => {
            return match details::run(app, actor, name, i).await? {
                Some(value) => Ok(Some(value)),
                None => machine::run(app, actor, name, i).await,
            };
        }
    }))
}

pub async fn of_organization(app: &App, actor: &Actor, t: &Table) -> AppResult<Vec<Value>> {
    let column = if t.name == "invitation" || t.name == "member" {
        "organization_id"
    } else {
        "organizationId"
    };
    find(app, t, column, std::slice::from_ref(&actor.org_id)).await
}

/// The environments with the lists of their services, limited to what a member may see.
async fn fill(
    app: &App,
    actor: &Actor,
    environments: &mut [Value],
    extra: &[&str],
) -> AppResult<()> {
    let of = shape::ids(environments, "environmentId");
    for (list, t, status) in &SERVICES {
        let mut columns = vec!["name", "environmentId", t.id, *status];
        columns.extend(extra);
        if t.name == "application" || t.name == "compose" {
            columns.extend(extra.iter().filter(|c| **c == "serverId").map(|_| "icon"));
        }
        let columns: Vec<String> = columns.iter().map(|c| format!("\"{c}\"")).collect();
        let rows: Vec<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
            r#"select to_jsonb(x) from (select {}, "createdAt" as sort from "{}"
               where "environmentId" = any($1) and ($2::text[] is null or "{}" = any($2)) order by "createdAt") x"#,
            columns.join(", "),
            t.name,
            t.id
        )))
        .bind(&of)
        .bind(actor.services())
        .fetch_all(&app.pool)
        .await?;
        let mut rows: Vec<Value> = rows
            .into_iter()
            .map(|mut row| {
                row.as_object_mut().map(|r| r.remove("sort"));
                row
            })
            .collect();
        if extra.contains(&"serverId") {
            one(app, &mut rows, "server", "serverId", &shape::SERVER).await?;
            shape::trim(&mut rows, "server", &["name", "serverId"]);
        }
        if extra.contains(&"serverId") && matches!(t.name, "application" | "compose") {
            many(app, &mut rows, "domains", t.id, &shape::DOMAIN, t.id).await?;
            for row in &mut rows {
                let first = row["domains"][0]["host"].clone();
                row["domains"] = match first {
                    Value::Null => json!([]),
                    host => json!([{"host": host}]),
                };
            }
        }
        shape::group(environments, list, "environmentId", "environmentId", rows);
    }
    Ok(())
}

async fn add_tags(app: &App, projects: &mut [Value]) -> AppResult<()> {
    let mut links = find(
        app,
        &shape::PROJECT_TAG,
        "projectId",
        &shape::ids(projects, "projectId"),
    )
    .await?;
    one(app, &mut links, "tag", "tagId", &shape::TAG).await?;
    shape::group(projects, "projectTags", "projectId", "projectId", links);
    Ok(())
}

async fn visible_projects(app: &App, actor: &Actor) -> AppResult<Vec<Value>> {
    let mut rows = of_organization(app, actor, &shape::PROJECT).await?;
    if let Some(allowed) = actor.projects() {
        rows.retain(|p| allowed.iter().any(|a| p["projectId"] == a.as_str()));
    }
    Ok(rows)
}

async fn visible_environments(
    app: &App,
    actor: &Actor,
    projects: &[String],
) -> AppResult<Vec<Value>> {
    let mut rows = find(app, &shape::ENVIRONMENT, "projectId", projects).await?;
    if let Some(allowed) = actor.environments() {
        rows.retain(|e| allowed.iter().any(|a| e["environmentId"] == a.as_str()));
    }
    Ok(rows)
}

async fn projects(app: &App, actor: &Actor) -> AppResult<Value> {
    let mut projects = visible_projects(app, actor).await?;
    let ids = shape::ids(&projects, "projectId");
    let mut environments = visible_environments(app, actor, &ids).await?;
    fill(app, actor, &mut environments, &[]).await?;
    shape::group(
        &mut projects,
        "environments",
        "projectId",
        "projectId",
        environments,
    );
    add_tags(app, &mut projects).await?;
    Ok(projects.into())
}

const DETAILS: &[&str] = &["description", "appName", "createdAt", "serverId"];

async fn project(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let mut found = visible_projects(app, actor).await?;
    found.retain(|p| p["projectId"] == id);
    let mut environments = visible_environments(app, actor, &[id.to_string()]).await?;
    fill(app, actor, &mut environments, DETAILS).await?;
    shape::group(
        &mut found,
        "environments",
        "projectId",
        "projectId",
        environments,
    );
    add_tags(app, &mut found).await?;
    only(found)
}

async fn environments_of(app: &App, actor: &Actor, project: &str) -> AppResult<Value> {
    let mut parent = visible_projects(app, actor).await?;
    parent.retain(|p| p["projectId"] == project);
    let parent = only(parent)?;
    let mut rows = visible_environments(app, actor, &[project.to_string()]).await?;
    fill(app, actor, &mut rows, DETAILS).await?;
    for row in &mut rows {
        row["project"] = parent.clone();
    }
    Ok(rows.into())
}

async fn environment(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let mut rows = find(app, &shape::ENVIRONMENT, "environmentId", &[id.to_string()]).await?;
    if !actor
        .environments()
        .is_none_or(|allowed| allowed.iter().any(|a| a == id))
    {
        return Err(AppError::NotFound);
    }
    one(app, &mut rows, "project", "projectId", &shape::PROJECT).await?;
    rows.retain(|e| e["project"]["organizationId"] == actor.org_id.as_str());
    fill(app, actor, &mut rows, DETAILS).await?;
    let mut environment = only(rows)?;
    canvas::add_details(app, &mut environment).await?;
    Ok(environment)
}

async fn project_tree(app: &App, actor: &Actor) -> AppResult<Value> {
    let mut projects = visible_projects(app, actor).await?;
    let ids = shape::ids(&projects, "projectId");
    let mut environments = visible_environments(app, actor, &ids).await?;
    fill(
        app,
        actor,
        &mut environments,
        &[
            "description",
            "appName",
            "createdAt",
            "serverId",
            "assignedTo",
        ],
    )
    .await?;
    shape::group(
        &mut projects,
        "environments",
        "projectId",
        "projectId",
        environments,
    );
    for project in &mut projects {
        project.as_object_mut().map(|p| p.remove("env"));
        for environment in project["environments"].as_array_mut().into_iter().flatten() {
            environment.as_object_mut().map(|e| e.remove("env"));
        }
    }
    Ok(projects.into())
}

async fn onboarding(app: &App, actor: &Actor) -> AppResult<Value> {
    let projects: i64 = sqlx::query_scalar(
        r#"select count(*) from project where "organizationId" = $1 and ($2::text[] is null or "projectId" = any($2))"#,
    )
    .bind(&actor.org_id)
    .bind(actor.projects())
    .fetch_one(&app.pool)
    .await?;
    Ok(json!({
        "shouldShowOnboarding": false, "onboardingStep": 0, "projectCount": projects,
        "requiresPlan": false, "planSkipped": true, "canSkipPlan": true, "plan": null,
        "hasActiveAccess": true, "hasPaymentIssue": false, "hasPaymentMethod": true,
        "isAnnual": false, "isEnterpriseCloud": false,
        "canManageBilling": false, "isOwner": actor.role == "owner",
    }))
}

/// The environment of a service, with its project.
pub async fn place_in_project(app: &App, rows: &mut [Value]) -> AppResult<()> {
    let ids = shape::ids(rows, "environmentId");
    let mut environments = find(app, &shape::ENVIRONMENT, "environmentId", &ids).await?;
    one(
        app,
        &mut environments,
        "project",
        "projectId",
        &shape::PROJECT,
    )
    .await?;
    shape::place(
        rows,
        "environment",
        "environmentId",
        "environmentId",
        environments,
    );
    Ok(())
}

/// What all services have in common. Loading the service checks that the caller may see it.
async fn service(app: &App, actor: &Actor, t: &'static Table, id: &str) -> AppResult<Vec<Value>> {
    let s = swarm::load(app, actor, t.name, id).await?;
    let mut rows = vec![t.shape(s.row)?];
    place_in_project(app, &mut rows).await?;
    many(app, &mut rows, "mounts", t.id, &shape::MOUNT, t.id).await?;
    one(app, &mut rows, "server", "serverId", &shape::SERVER).await?;
    Ok(rows)
}

async fn gitea_url(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let url: Option<String> = sqlx::query_scalar(
        r#"select x."giteaUrl" from gitea x join git_provider g using ("gitProviderId")
           where x."giteaId" = $1 and g."organizationId" = $2
             and (g."userId" = $3 or g."sharedWithOrganization")"#,
    )
    .bind(id)
    .bind(&actor.org_id)
    .bind(&actor.id)
    .fetch_optional(&app.pool)
    .await?;
    url.map(Value::from).ok_or(AppError::NotFound)
}

/// The images of the last versions are kept, so only those can be gone back to.
async fn offer_rollback(app: &App, application: &str, rows: &mut [Value]) -> AppResult<()> {
    let kept: Vec<String> = sqlx::query_scalar(
        r#"select d."deploymentId" from deployment d join application a using ("applicationId")
           where d."applicationId" = $1 and a."sourceType"::text <> 'docker'
             and d.status = 'done' and d."logPath" like 'job:%'
           order by d."createdAt" desc offset 1 limit 4"#,
    )
    .bind(application)
    .fetch_all(&app.pool)
    .await?;
    for row in rows {
        if let Some(id) = row["deploymentId"]
            .as_str()
            .filter(|id| kept.iter().any(|k| k == id))
        {
            row["rollback"] = serde_json::json!({"rollbackId": id});
        }
    }
    Ok(())
}

async fn add_git(app: &App, rows: &mut [Value]) -> AppResult<()> {
    for (name, key, t) in GIT {
        one(app, rows, name, key, t).await?;
    }
    Ok(())
}

async fn application(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let t = &shape::APPLICATION;
    let mut rows = service(app, actor, t, id).await?;
    for (name, child) in [
        ("domains", &shape::DOMAIN),
        ("deployments", &shape::DEPLOYMENT),
        ("redirects", &shape::REDIRECT),
        ("security", &shape::SECURITY),
        ("ports", &shape::PORT),
        ("previewDeployments", &shape::PREVIEW),
    ] {
        many(app, &mut rows, name, t.id, child, t.id).await?;
    }
    add_git(app, &mut rows).await?;
    for (name, key) in [
        ("registry", "registryId"),
        ("buildRegistry", "buildRegistryId"),
        ("rollbackRegistry", "rollbackRegistryId"),
    ] {
        one(app, &mut rows, name, key, &shape::REGISTRY).await?;
    }
    one(
        app,
        &mut rows,
        "buildServer",
        "buildServerId",
        &shape::SERVER,
    )
    .await?;
    let mut row = only(rows)?;
    let (reachable, source) = git_access(app, actor, &row).await?;
    row["hasGitProviderAccess"] = reachable.into();
    row["unauthorizedProvider"] = source;
    Ok(row)
}

/// Whether the caller may use the Git account that a service takes its code from.
async fn git_access(app: &App, actor: &Actor, row: &Value) -> AppResult<(bool, Value)> {
    let source = row["sourceType"].as_str().unwrap_or("").to_string();
    let account = row[&source]["gitProviderId"].as_str();
    let Some(account) = account else {
        return Ok((true, Value::Null));
    };
    let reachable: bool = sqlx::query_scalar(
        r#"select exists (select 1 from git_provider where "gitProviderId" = $1 and "organizationId" = $2
             and ("userId" = $3 or "sharedWithOrganization"))"#,
    )
    .bind(account)
    .bind(&actor.org_id)
    .bind(&actor.id)
    .fetch_one(&app.pool)
    .await?;
    Ok((
        reachable,
        if reachable {
            Value::Null
        } else {
            source.into()
        },
    ))
}

async fn add_backups(app: &App, rows: &mut [Value], t: &Table) -> AppResult<()> {
    let mut backups = find(app, &shape::BACKUP, t.id, &shape::ids(rows, t.id)).await?;
    one(
        app,
        &mut backups,
        "destination",
        "destinationId",
        &shape::DESTINATION,
    )
    .await?;
    many(
        app,
        &mut backups,
        "deployments",
        "backupId",
        &shape::DEPLOYMENT,
        "backupId",
    )
    .await?;
    shape::group(rows, "backups", t.id, t.id, backups);
    Ok(())
}

async fn compose(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let t = &shape::COMPOSE;
    let mut rows = service(app, actor, t, id).await?;
    many(app, &mut rows, "domains", t.id, &shape::DOMAIN, t.id).await?;
    many(
        app,
        &mut rows,
        "deployments",
        t.id,
        &shape::DEPLOYMENT,
        t.id,
    )
    .await?;
    add_git(app, &mut rows).await?;
    add_backups(app, &mut rows, t).await?;
    let mut row = only(rows)?;
    let (reachable, source) = git_access(app, actor, &row).await?;
    row["hasGitProviderAccess"] = reachable.into();
    row["unauthorizedProvider"] = source;
    Ok(row)
}

async fn database(app: &App, actor: &Actor, t: &'static Table, id: &str) -> AppResult<Value> {
    let mut rows = service(app, actor, t, id).await?;
    if t.name != "redis" {
        add_backups(app, &mut rows, t).await?;
    }
    only(rows)
}

async fn deployments(
    app: &App,
    actor: &Actor,
    action: &str,
    i: &Input,
) -> AppResult<Option<Value>> {
    Ok(Some(match action {
        "all" | "allByCompose" => {
            let t = if action == "all" {
                &shape::APPLICATION
            } else {
                &shape::COMPOSE
            };
            let id = i.text(t.id);
            swarm::load(app, actor, t.name, &id).await?;
            find(app, &shape::DEPLOYMENT, t.id, &[id]).await?.into()
        }
        "allByType" => {
            let id = i.text("id");
            let column = match i.text("type").as_str() {
                "application" => "applicationId",
                "compose" => "composeId",
                "server" => "serverId",
                "schedule" => "scheduleId",
                "previewDeployment" => "previewDeploymentId",
                "backup" => "backupId",
                "volumeBackup" => "volumeBackupId",
                _ => return bad("This kind of deployment is not known."),
            };
            check_parent(app, actor, column, &id).await?;
            let mut rows = find(app, &shape::DEPLOYMENT, column, std::slice::from_ref(&id)).await?;
            for row in &mut rows {
                row["rollback"] = Value::Null;
            }
            if column == "applicationId" {
                offer_rollback(app, &id, &mut rows).await?;
            }
            rows.into()
        }
        "allCentralized" => {
            let limit = i.number("limit", 1000)?.clamp(1, 1000);
            all_deployments(app, actor, limit).await?
        }
        "lastByEnvironment" => sqlx::query_scalar(
            r#"select coalesce(jsonb_agg(x), '[]') from (
                 select coalesce(d."applicationId", d."composeId") as "serviceId", max(d."createdAt") as "createdAt"
                 from deployment d left join application a on a."applicationId" = d."applicationId"
                   left join compose c on c."composeId" = d."composeId"
                   join environment e on e."environmentId" = coalesce(a."environmentId", c."environmentId")
                   join project p on p."projectId" = e."projectId"
                 where e."environmentId" = $1 and p."organizationId" = $2
                   and ($3::text[] is null or coalesce(d."applicationId", d."composeId") = any($3))
                 group by 1) x"#,
        )
        .bind(i.text("environmentId"))
        .bind(&actor.org_id)
        .bind(actor.services())
        .fetch_one(&app.pool)
        .await?,
        "queueList" => queue(app, actor).await?,
        _ => return Ok(None),
    }))
}

/// Loads what a deployment belongs to, which fails for someone who may not see it.
async fn check_parent(app: &App, actor: &Actor, column: &str, id: &str) -> AppResult<()> {
    let table = match column {
        "applicationId" => return swarm::load(app, actor, "application", id).await.map(drop),
        "composeId" => return swarm::load(app, actor, "compose", id).await.map(drop),
        "serverId" => {
            actor.check(true, "/servers/{id}", id)?;
            return crate::servers::open(app, actor, id).await.map(drop);
        }
        "scheduleId" => "schedule",
        "previewDeploymentId" => "preview_deployments",
        "backupId" => "backup",
        _ => "volume_backup",
    };
    let row: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"select to_jsonb(t) from "{table}" t where "{column}" = $1"#
    )))
    .bind(id)
    .fetch_one(&app.pool)
    .await?;
    check_owner(app, actor, &row).await.map(drop)
}

/// Loads the service of a row, which fails for someone who may not see it. Plans can belong to a
/// server or an organization instead.
pub async fn check_owner(
    app: &App,
    actor: &Actor,
    row: &Value,
) -> AppResult<Option<swarm::Service>> {
    let owner = SERVICES
        .iter()
        .find_map(|(_, t, _)| Some((t.name, row[t.id].as_str()?)));
    match owner {
        Some((table, id)) => swarm::load(app, actor, table, id).await.map(Some),
        None if actor.is_admin() && row.is_object() => match row["serverId"].as_str() {
            Some(server) => crate::servers::reach(app, actor, server)
                .await
                .map(|_| None),
            None if row["organizationId"] == actor.org_id.as_str() || actor.local => Ok(None),
            None => Err(AppError::NotFound),
        },
        None => Err(AppError::NotFound),
    }
}

async fn all_deployments(app: &App, actor: &Actor, limit: i64) -> AppResult<Value> {
    let mut rows: Vec<Value> = sqlx::query_scalar(
        r#"select to_jsonb(d) from deployment d left join application a on a."applicationId" = d."applicationId"
             left join compose c on c."composeId" = d."composeId"
             join environment e on e."environmentId" = coalesce(a."environmentId", c."environmentId")
             join project p on p."projectId" = e."projectId"
           where p."organizationId" = $1 and ($2::text[] is null or coalesce(d."applicationId", d."composeId") = any($2))
           order by d."createdAt" desc limit $3"#,
    )
    .bind(&actor.org_id)
    .bind(actor.services())
    .bind(limit)
    .fetch_all(&app.pool)
    .await?;
    for row in &mut rows {
        *row = shape::DEPLOYMENT.shape(row.take())?;
    }
    for (name, t) in [
        ("application", &shape::APPLICATION),
        ("compose", &shape::COMPOSE),
    ] {
        let mut services = find(app, t, t.id, &shape::ids(&rows, t.id)).await?;
        place_in_project(app, &mut services).await?;
        one(app, &mut services, "server", "serverId", &shape::SERVER).await?;
        for s in &mut services {
            let mut short = pick(s, &["name", "appName", t.id]);
            if t.name == "compose" {
                short["icon"] = s["icon"].clone();
            }
            short["environment"] = pick(&s["environment"], &["environmentId", "name"]);
            short["environment"]["project"] =
                pick(&s["environment"]["project"], &["projectId", "name"]);
            short["server"] = pick(&s["server"], &["serverId", "name", "serverType"]);
            *s = short;
        }
        shape::place(&mut rows, name, t.id, t.id, services);
    }
    one(app, &mut rows, "server", "serverId", &shape::SERVER).await?;
    shape::trim(&mut rows, "server", &["serverId", "name", "serverType"]);
    one(
        app,
        &mut rows,
        "buildServer",
        "buildServerId",
        &shape::SERVER,
    )
    .await?;
    shape::trim(
        &mut rows,
        "buildServer",
        &["serverId", "name", "serverType"],
    );
    Ok(rows.into())
}

async fn queue(app: &App, actor: &Actor) -> AppResult<Value> {
    let running: Vec<String> = app.jobs.lock().unwrap().keys().cloned().collect();
    let logs: Vec<String> = running.iter().map(|id| format!("job:{id}")).collect();
    let waiting: Vec<String> = {
        let queues = app.builds.lock().unwrap();
        queues
            .values()
            .flat_map(|q| q.iter().skip(1))
            .cloned()
            .collect()
    };
    let rows = find(app, &shape::DEPLOYMENT, "logPath", &logs).await?;
    let mut out = Vec::new();
    for row in rows {
        let found = [&shape::APPLICATION, &shape::COMPOSE]
            .into_iter()
            .find_map(|t| Some((t, row[t.id].as_str()?.to_string())));
        let Some((t, id)) = found else { continue };
        let Ok(s) = swarm::load(app, actor, t.name, &id).await else {
            continue;
        };
        let job = row["logPath"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches("job:");
        let time = |key: &str| {
            row[key]
                .as_str()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .map(|t| t.timestamp_millis())
        };
        let mut data = Map::new();
        data.insert(t.id.into(), id.clone().into());
        data.insert("applicationType".into(), t.name.into());
        data.insert("titleLog".into(), row["title"].clone());
        out.push(json!({
            "id": job, "name": "deployments", "data": data,
            "timestamp": time("createdAt"), "processedOn": time("startedAt"), "finishedOn": null,
            "state": if waiting.iter().any(|w| w == job) { "waiting" } else { "active" },
            "servicePath": {
                "href": format!("/project/{}?environmentId={}&service={id}&tab=deployments", s.project.id, s.environment.id),
                "label": if t.name == "compose" { "Compose" } else { "Application" },
            },
        }));
    }
    Ok(out.into())
}

async fn previews(app: &App, actor: &Actor, application: &str) -> AppResult<Value> {
    swarm::load(app, actor, "application", application).await?;
    let mut rows = find(
        app,
        &shape::PREVIEW,
        "applicationId",
        &[application.to_string()],
    )
    .await?;
    many(
        app,
        &mut rows,
        "deployments",
        "previewDeploymentId",
        &shape::DEPLOYMENT,
        "previewDeploymentId",
    )
    .await?;
    one(app, &mut rows, "domain", "domainId", &shape::DOMAIN).await?;
    Ok(rows.into())
}

/// The services that plans can belong to, with the few columns their lists show.
pub async fn add_owners(app: &App, rows: &mut [Value]) -> AppResult<()> {
    for (_, t, _) in &SERVICES {
        one(app, rows, t.name, t.id, t).await?;
        shape::trim(rows, t.name, &[t.id, "appName", "name", "serverId"]);
    }
    Ok(())
}

async fn schedules(app: &App, actor: &Actor, id: &str, kind: &str) -> AppResult<Value> {
    let mut rows = match kind {
        "server" | "dokploy-server" => {
            if !actor.is_admin() {
                return Err(AppError::Forbidden(
                    "Only owners and admins can see the schedules of a server.",
                ));
            }
            if kind == "server" {
                crate::servers::open(app, actor, id).await?;
                find(app, &shape::SCHEDULE, "serverId", &[id.to_string()]).await?
            } else {
                let mut rows = find(
                    app,
                    &shape::SCHEDULE,
                    "scheduleType",
                    &["dokploy-server".to_string()],
                )
                .await?;
                rows.retain(|r| {
                    r["organizationId"] == actor.org_id.as_str()
                        || (r["organizationId"].is_null() && actor.local)
                });
                rows
            }
        }
        kind => {
            let t = shape::service(kind).ok_or(AppError::NotFound)?;
            swarm::load(app, actor, t.name, id).await?;
            find(app, &shape::SCHEDULE, t.id, &[id.to_string()]).await?
        }
    };
    add_owners(app, &mut rows).await?;
    one(app, &mut rows, "server", "serverId", &shape::SERVER).await?;
    many(
        app,
        &mut rows,
        "deployments",
        "scheduleId",
        &shape::DEPLOYMENT,
        "scheduleId",
    )
    .await?;
    Ok(rows.into())
}

async fn volume_backups(app: &App, actor: &Actor, id: &str, kind: &str) -> AppResult<Value> {
    let t = shape::service(kind).ok_or(AppError::NotFound)?;
    swarm::load(app, actor, t.name, id).await?;
    let mut rows = find(app, &shape::VOLUME_BACKUP, t.id, &[id.to_string()]).await?;
    add_owners(app, &mut rows).await?;
    Ok(rows.into())
}

/// The service with this id, whatever its kind.
async fn any_service(app: &App, actor: &Actor, id: &str) -> AppResult<swarm::Service> {
    let kind: String = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"with svc as ({}) select kind from svc where id = $1 and "organizationId" = $2"#,
        crate::runs::SERVICES
    )))
    .bind(id)
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    let table = crate::runs::table(&kind)?;
    swarm::load(app, actor, table, id).await
}

async fn servers(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Option<Value>> {
    let options = |kind: &'static str| async move {
        let mut rows = of_organization(app, actor, &shape::SERVER).await?;
        rows.retain(|s| s["serverType"] == kind && s["sshKeyId"].is_string());
        AppResult::Ok(rows)
    };
    Ok(Some(match action {
        "all" => {
            api::allow(actor, "server.all", "", i)?;
            let mut rows = of_organization(app, actor, &shape::SERVER).await?;
            let counts: Vec<(String, i64)> = sqlx::query_as(AssertSqlSafe(format!(
                r#"with svc as ({}) select "serverId", count(*) from svc
                   where "organizationId" = $1 and "serverId" is not null group by 1"#,
                crate::runs::SERVICES
            )))
            .bind(&actor.org_id)
            .fetch_all(&app.pool)
            .await?;
            for row in &mut rows {
                let count = counts
                    .iter()
                    .find(|(id, _)| row["serverId"] == id.as_str())
                    .map_or(0, |(_, n)| *n);
                row["totalSum"] = count.into();
                row["isCloudServer"] = false.into();
            }
            rows.into()
        }
        "one" => {
            let id = i.text("serverId");
            api::allow(actor, "server.one", &id, i)?;
            let mut rows = of_organization(app, actor, &shape::SERVER).await?;
            rows.retain(|s| s["serverId"] == id.as_str());
            one(app, &mut rows, "sshKey", "sshKeyId", &shape::SSH_KEY).await?;
            many(
                app,
                &mut rows,
                "deployments",
                "serverId",
                &shape::DEPLOYMENT,
                "serverId",
            )
            .await?;
            let mut row = only(rows)?;
            row["isCloudServer"] = false.into();
            row
        }
        "withSSHKey" => options("deploy").await?.into(),
        "buildServers" => options("build").await?.into(),
        "allForPermissions" => {
            api::allow(actor, "server.allForPermissions", "", i)?;
            let rows = of_organization(app, actor, &shape::SERVER).await?;
            let keys = ["serverId", "name", "ipAddress", "serverType"];
            rows.iter().map(|s| pick(s, &keys)).collect()
        }
        "getAgentContainerMetrics" if !i.text("serviceId").is_empty() => {
            let s = any_service(app, actor, &i.text("serviceId")).await?;
            let (name, range) = (i.text("appName"), i.text("range"));
            let name = Some(name.as_str()).filter(|n| !n.is_empty());
            history::container(app, s.server_id(), name, &range, Some(s.app_name()?)).await?
        }
        "getAgentMetrics"
        | "getAgentLatestContainers"
        | "getAgentContainerMetrics"
        | "getAgentSendError"
        | "getAgentSettings" => {
            let server = match i.text("serverId") {
                id if id.is_empty() => "local".to_string(),
                id => id,
            };
            api::allow(actor, "server.getServerMetrics", &server, i)?;
            crate::servers::reach(app, actor, &server).await?;
            let range = i.text("range");
            match action {
                "getAgentMetrics" => {
                    let id = Some(server.as_str()).filter(|s| *s != "local");
                    let ip = crate::servers::address(app, id).await?;
                    history::host(app, &server, &range, ip).await?
                }
                "getAgentLatestContainers" => history::latest_containers(app, &server).await?,
                "getAgentContainerMetrics" => {
                    history::container(app, &server, Some(&i.text("appName")), &range, None).await?
                }
                "getAgentSettings" => crate::monitor::limits(app, &server).await?,
                _ => Value::Null,
            }
        }
        "terminalAccess" => {
            let server = i.text("serverId");
            crate::servers::reach(app, actor, &server).await?;
            json!({"needsCode": crate::terminal::guarded(app, actor, &server).await?})
        }
        _ => return Ok(None),
    }))
}

const PERSON: &str = r#"jsonb_build_object('id', u.id, 'firstName', u."firstName", 'lastName', u."lastName",
    'email', u.email, 'image', u.image, 'banned', coalesce(u.banned, false), 'twoFactorEnabled', coalesce(u.two_factor_enabled, false),
    'allowImpersonation', false, 'sendInvoiceNotifications', false)"#;

async fn members(app: &App, actor: &Actor, user: Option<&str>) -> AppResult<Vec<Value>> {
    let rows: Vec<(Value, Value)> = sqlx::query_as(AssertSqlSafe(format!(
        r#"select to_jsonb(m), {PERSON} from member m join "user" u on u.id = m.user_id
           where m.organization_id = $1 and ($2::text is null or u.id = $2) order by m.created_at"#
    )))
    .bind(&actor.org_id)
    .bind(user)
    .fetch_all(&app.pool)
    .await?;
    rows.into_iter()
        .map(|(member, person)| {
            let mut row = shape::MEMBER.shape(member)?;
            row["user"] = person;
            Ok(row)
        })
        .collect()
}

pub async fn is_instance_owner(app: &App, actor: &Actor) -> AppResult<bool> {
    let owner: String =
        sqlx::query_scalar("select owner_id from organization order by created_at, id limit 1")
            .fetch_one(&app.pool)
            .await?;
    Ok(owner == actor.id)
}

async fn user(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Option<Value>> {
    Ok(Some(match action {
        "get" => {
            let mut row = only(members(app, actor, Some(&actor.id)).await?)?;
            for list in [
                "accessedProjects",
                "accessedEnvironments",
                "accessedServices",
            ] {
                row.as_object_mut().map(|r| r.remove(list));
            }
            let keys: Vec<Value> = sqlx::query_scalar(
                "select to_jsonb(k) from (select id, name, prefix, enabled, expires_at, created_at, access, metadata
                 from apikey where reference_id = $1 order by created_at desc) k",
            )
            .bind(&actor.id)
            .fetch_all(&app.pool)
            .await?;
            row["user"]["apiKeys"] = keys
                .into_iter()
                .map(|key| {
                    let mut key = shape::KEY.shape(key)?;
                    let details = key.as_object_mut().and_then(|k| k.remove("metadata"));
                    let details: Value = details
                        .as_ref()
                        .and_then(Value::as_str)
                        .and_then(|text| serde_json::from_str(text).ok())
                        .unwrap_or_default();
                    let organization = details["organizationId"].as_str().unwrap_or("");
                    key["hasOrganization"] = (!organization.is_empty()).into();
                    AppResult::Ok(key)
                })
                .collect::<AppResult<Vec<_>>>()?
                .into();
            for (key, value) in [
                ("stripeCustomerId", Value::Null),
                ("stripeSubscriptionId", Value::Null),
                ("serversQuantity", 0.into()),
                ("isEnterpriseCloud", false.into()),
            ] {
                row["user"][key] = value;
            }
            row["isInstanceOwner"] = is_instance_owner(app, actor).await?.into();
            row["signInBlock"] = crate::sign_in::block(app, &actor.id, &actor.org_id, &actor.token)
                .await?
                .into();
            row
        }
        "all" => {
            api::allow(actor, "user.all", "", i)?;
            members(app, actor, None).await?.into()
        }
        "one" => {
            let id = i.text("userId");
            if id != actor.id {
                api::allow(actor, "user.one", &id, i)?;
            }
            only(members(app, actor, Some(&id)).await?)?
        }
        "getPermissions" => permissions(actor),
        "haveRootAccess" => false.into(),
        "getBackups" => {
            if !actor.is_admin() || !actor.local {
                return Err(AppError::Forbidden(
                    "Only an admin of the first organization can see the backups of OpenDeploy.",
                ));
            }
            web_server_backups(app).await?
        }
        "listSessions" => {
            let mut rows = crate::account::sessions_json(app, actor).await?;
            let own: String = sqlx::query_scalar("select id from session where token = $1")
                .bind(&actor.token)
                .fetch_one(&app.pool)
                .await?;
            for row in rows.as_array_mut().into_iter().flatten() {
                row["isCurrent"] = (row["id"] == own.as_str()).into();
                for key in ["createdAt", "expiresAt"] {
                    if let Some(time) = row[key].as_str() {
                        row[key] = format!("{}Z", time.trim_end_matches('Z')).into();
                    }
                }
            }
            rows
        }
        "signInRequirementOrgs" => crate::sign_in::organizations(app, actor).await?,
        "signInRequirementStatus" => crate::sign_in::status(app, actor).await?,
        _ => return Ok(None),
    }))
}

async fn web_server_backups(app: &App) -> AppResult<Value> {
    let mut rows = find(
        app,
        &shape::BACKUP,
        "databaseType",
        &["web-server".to_string()],
    )
    .await?;
    one(
        app,
        &mut rows,
        "destination",
        "destinationId",
        &shape::DESTINATION,
    )
    .await?;
    many(
        app,
        &mut rows,
        "deployments",
        "backupId",
        &shape::DEPLOYMENT,
        "backupId",
    )
    .await?;
    Ok(json!({"backups": rows}))
}

/// The actions of every resource. The last list is what a member may always do, inside the services
/// that they have access to.
const RESOURCES: [(&str, &[&str], &[&str]); 35] = [
    ("organization", &["update", "delete"], &[]),
    ("member", &["read", "create", "update", "delete"], &[]),
    ("invitation", &["create", "cancel"], &[]),
    ("team", &["create", "update", "delete"], &[]),
    ("ac", &["create", "read", "update", "delete"], &["read"]),
    ("project", &["create", "delete"], &[]),
    ("service", &["create", "read", "delete"], &["read"]),
    ("environment", &["create", "read", "delete"], &["read"]),
    ("docker", &["read"], &[]),
    ("sshKeys", &["read", "create", "delete"], &[]),
    ("gitProviders", &["read", "create", "delete"], &[]),
    ("traefikFiles", &["read", "write"], &[]),
    ("api", &["read"], &[]),
    ("telemetryProvider", &["read", "create", "delete"], &[]),
    ("sandbox", &["read", "create", "delete"], &[]),
    (
        "volume",
        &["read", "create", "delete"],
        &["read", "create", "delete"],
    ),
    (
        "deployment",
        &["read", "create", "cancel"],
        &["read", "create", "cancel"],
    ),
    ("envVars", &["read", "write"], &["read", "write"]),
    ("projectEnvVars", &["read", "write"], &["read", "write"]),
    ("environmentEnvVars", &["read", "write"], &["read", "write"]),
    ("server", &["read", "create", "delete", "terminal"], &[]),
    ("registry", &["read", "create", "delete"], &[]),
    ("certificate", &["read", "create", "update", "delete"], &[]),
    (
        "backup",
        &["read", "create", "update", "delete", "restore"],
        &["read", "create", "update", "delete", "restore"],
    ),
    (
        "volumeBackup",
        &["read", "create", "update", "delete", "restore"],
        &["read", "create", "update", "delete", "restore"],
    ),
    (
        "schedule",
        &["read", "create", "update", "delete"],
        &["read", "create", "update", "delete"],
    ),
    (
        "domain",
        &["read", "create", "delete"],
        &["read", "create", "delete"],
    ),
    ("destination", &["read", "create", "delete"], &[]),
    ("notification", &["read", "create", "update", "delete"], &[]),
    ("tag", &["read", "create", "update", "delete"], &["read"]),
    ("logs", &["read"], &["read"]),
    ("monitoring", &["read"], &["read"]),
    (
        "vaultProvider",
        &["read", "create", "update", "delete"],
        &["read"],
    ),
    ("dnsProvider", &["read", "create", "update", "delete"], &[]),
    ("ai", &["read", "create", "update", "delete"], &[]),
];

fn permissions(actor: &Actor) -> Value {
    let given = |resource: &str, action: &str| -> bool {
        let right = match (resource, action) {
            ("project", "create") => "create_projects",
            ("project", "delete") => "delete_projects",
            ("service", "create") => "create_services",
            ("service", "delete") => "delete_services",
            ("environment", "create") => "create_environments",
            ("environment", "delete") => "delete_environments",
            ("traefikFiles", "read") => "traefik_files",
            ("docker", "read") => "docker",
            ("api", "read") => "api",
            ("sshKeys", _) => "ssh_keys",
            ("gitProviders", _) => "git",
            _ => return false,
        };
        actor.may(right)
    };
    let mut out: Map<String, Value> = RESOURCES
        .iter()
        .map(|(resource, actions, always)| {
            let actions: Map<String, Value> = actions
                .iter()
                .map(|action| {
                    let allowed = if actor.is_admin() {
                        actor.role == "owner" || (*resource, *action) != ("organization", "delete")
                    } else {
                        actor.role == "member"
                            && (always.contains(action) || given(resource, action))
                    };
                    (action.to_string(), allowed.into())
                })
                .collect();
            (resource.to_string(), actions.into())
        })
        .collect();
    // Enterprise features that OpenDeploy does not have.
    out.insert("auditLog".into(), json!({"read": false}));
    out.insert("resourceLimits".into(), json!({"override": false}));
    out.into()
}

async fn organization(
    app: &App,
    actor: &Actor,
    action: &str,
    i: &Input,
) -> AppResult<Option<Value>> {
    Ok(Some(match action {
        "all" => {
            let ids: Vec<String> = actor.orgs.iter().map(|(id, _)| id.clone()).collect();
            let mut rows = find(app, &shape::ORGANIZATION, "id", &ids).await?;
            let mut own = find(
                app,
                &shape::MEMBER,
                "user_id",
                std::slice::from_ref(&actor.id),
            )
            .await?;
            for row in &mut own {
                for list in [
                    "accessedProjects",
                    "accessedEnvironments",
                    "accessedServices",
                ] {
                    row.as_object_mut().map(|r| r.remove(list));
                }
            }
            shape::group(&mut rows, "members", "id", "organizationId", own);
            rows.into()
        }
        "active" => only(
            find(
                app,
                &shape::ORGANIZATION,
                "id",
                std::slice::from_ref(&actor.org_id),
            )
            .await?,
        )?,
        "one" => {
            let id = i.text("organizationId");
            if !actor.orgs.iter().any(|(own, _)| *own == id) {
                return Err(AppError::NotFound);
            }
            only(find(app, &shape::ORGANIZATION, "id", &[id]).await?)?
        }
        "allInvitations" => {
            api::allow(actor, "organization.allInvitations", "", i)?;
            of_organization(app, actor, &shape::INVITATION)
                .await?
                .into()
        }
        _ => return Ok(None),
    }))
}

async fn git_providers(app: &App, actor: &Actor) -> AppResult<Value> {
    let rows: Vec<Value> = sqlx::query_scalar(
        r#"select to_jsonb(g) || jsonb_build_object(
             'isOwner', g."userId" = $2,
             'github', (select jsonb_build_object('githubId', x."githubId", 'githubAppName', x."githubAppName", 'githubAppId', x."githubAppId",
                'githubInstallationId', x."githubInstallationId", 'githubUrl', x."githubUrl",
                'isConfigured', x."githubPrivateKey" is not null and x."githubAppId" is not null and x."githubInstallationId" is not null)
                from github x where x."gitProviderId" = g."gitProviderId"),
             'gitlab', (select jsonb_build_object('gitlabId', x."gitlabId", 'applicationId', x.application_id, 'gitlabUrl', x."gitlabUrl",
                'isConfigured', x.access_token is not null and x.refresh_token is not null)
                from gitlab x where x."gitProviderId" = g."gitProviderId"),
             'gitea', (select jsonb_build_object('giteaId', x."giteaId", 'giteaUrl', x."giteaUrl", 'clientId', x.client_id,
                'isConfigured', x.access_token is not null and x.refresh_token is not null)
                from gitea x where x."gitProviderId" = g."gitProviderId"),
             'bitbucket', (select jsonb_build_object('bitbucketId', x."bitbucketId", 'bitbucketUsername', x."bitbucketUsername",
                'isConfigured', false, 'isDeprecated', x."appPassword" is not null and x."apiToken" is null)
                from bitbucket x where x."gitProviderId" = g."gitProviderId"),
             'azureDevops', (select jsonb_build_object('azureDevopsId', x."azureDevopsId", 'organizationUrl', x."organizationUrl")
                from azure_devops x where x."gitProviderId" = g."gitProviderId"))
           from git_provider g where g."organizationId" = $1 and (g."userId" = $2 or g."sharedWithOrganization")
           order by g."createdAt" desc"#,
    )
    .bind(&actor.org_id)
    .bind(&actor.id)
    .fetch_all(&app.pool)
    .await?;
    rows.into_iter()
        .map(|row| shape::GIT_PROVIDER.shape(row))
        .collect()
}

async fn verification_methods(app: &App, actor: &Actor) -> AppResult<Value> {
    Ok(sqlx::query_scalar(
        r#"select jsonb_build_object(
             'password', exists (select 1 from account where user_id = u.id and provider_id = 'credential' and password is not null),
             'requiresTotp', coalesce(u.two_factor_enabled, false),
             'passkey', exists (select 1 from passkey where user_id = u.id),
             'ssoProviderId', null, 'socialProviders', '[]'::jsonb)
           from "user" u where u.id = $1"#,
    )
    .bind(&actor.id)
    .fetch_one(&app.pool)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::Limits;
    use crate::auth::User;

    fn actor(role: &str, limits: Option<Limits>) -> Actor {
        let user = User {
            role: role.into(),
            ..Default::default()
        };
        Actor { user, limits }
    }

    #[test]
    fn only_owners_delete_organizations() {
        let owner = permissions(&actor("owner", None));
        let admin = permissions(&actor("admin", None));
        assert_eq!(owner["organization"]["delete"], true);
        assert_eq!(admin["organization"]["delete"], false);
        assert_eq!(admin["server"]["terminal"], true);
    }

    #[test]
    fn members_get_what_was_given_to_them() {
        let limits = Limits {
            create_services: true,
            ..Default::default()
        };
        let p = permissions(&actor("member", Some(limits)));
        assert_eq!(p["service"]["create"], true);
        assert_eq!(p["service"]["delete"], false);
        assert_eq!(p["domain"]["create"], true);
        assert_eq!(p["server"]["read"], false);
        let unknown = permissions(&actor("custom", Some(Limits::default())));
        assert_eq!(unknown["domain"]["read"], false);
    }
}
