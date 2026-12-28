use std::sync::LazyLock;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, Row};

use crate::access::Actor;
use crate::error::{AppError, AppResult};
use crate::overview::STATUSES;
use crate::runs::SERVICES;
use crate::util::is_docker_name;
use crate::{App, tags};

pub async fn server_time(actor: Actor) -> AppResult<Json<Value>> {
    let _ = actor;
    Ok(Json(json!({
        "time": chrono::Utc::now().to_rfc3339(),
        "timezone": "UTC",
    })))
}

pub async fn me(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let first: String =
        sqlx::query_scalar(r#"select coalesce("firstName", '') from "user" where id = $1"#)
            .bind(&actor.id)
            .fetch_optional(&app.pool)
            .await?
            .unwrap_or_default();
    Ok(Json(json!({
        "id": actor.id,
        "email": actor.email,
        "firstName": first,
        "role": actor.role,
        "orgId": actor.org_id,
        "orgs": actor.orgs.iter().map(|(id, name)| json!({"id": id, "name": name})).collect::<Vec<_>>(),
        "local": actor.local,
        "isAdmin": actor.is_admin(),
        "version": crate::update::VERSION,
        "permissions": {
            "createProjects": actor.may("create_projects"),
            "createServices": actor.may("create_services"),
            "deleteProjects": actor.may("delete_projects"),
            "deleteServices": actor.may("delete_services"),
            "docker": actor.may("docker"),
            "traefikFiles": actor.may("traefik_files"),
            "git": actor.may("git"),
            "sshKeys": actor.may("ssh_keys"),
        },
    })))
}

pub async fn projects(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let all_tags = tags::all(&app, &actor.org_id).await?;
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
             and ($4::text[] is null or e."environmentId"=any($4))
           left join svc on svc."environmentId"=e."environmentId" and ($3::text[] is null or svc.id=any($3))
           left join statuses t on t.id=svc.id left join activity on sid=svc.id
           where p."organizationId" = $1 and ($2::text[] is null or p."projectId" = any($2)) group by p."projectId" order by p."createdAt" desc"#
    )))
    .bind(&actor.org_id)
    .bind(actor.projects())
    .bind(actor.services())
    .bind(actor.environments())
    .fetch_all(&app.pool)
    .await?;
    // One scoped query for every project's service summaries (id, kind, name,
    // status), grouped in Rust below — no per-project request from the client.
    let summary_rows = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES})
           select e."projectId", svc.id, svc.kind, svc.name, coalesce(t.status, '')
             from svc join environment e on e."environmentId" = svc."environmentId"
             join project p on p."projectId" = e."projectId"
             left join statuses t on t.id = svc.id
            where p."organizationId" = $1 and ($2::text[] is null or p."projectId" = any($2))
              and ($3::text[] is null or svc.id = any($3))
              and ($4::text[] is null or e."environmentId" = any($4))
            order by svc.name"#
    )))
    .bind(&actor.org_id)
    .bind(actor.projects())
    .bind(actor.services())
    .bind(actor.environments())
    .fetch_all(&app.pool)
    .await?;
    let mut summaries: std::collections::HashMap<String, Vec<Value>> =
        std::collections::HashMap::new();
    for r in &summary_rows {
        summaries
            .entry(r.get::<String, _>(0))
            .or_default()
            .push(json!({
                "id": r.get::<String, _>(1),
                "kind": r.get::<String, _>(2),
                "name": r.get::<String, _>(3),
                "status": r.get::<String, _>(4),
            }));
    }
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            let own: Vec<String> = r.get(4);
            let n = |i: usize| r.get::<i64, _>(i);
            let id = r.get::<String, _>(0);
            json!({
                "id": id,
                "name": r.get::<String, _>(1),
                "description": r.get::<String, _>(2),
                "environments": n(3),
                "tags": all_tags.iter().filter(|t| own.contains(&t.id)).map(|t| json!({"id": t.id, "name": t.name, "color": t.color})).collect::<Vec<_>>(),
                "services": n(5),
                "applications": n(6),
                "databases": n(7),
                "compose": n(5) - n(6) - n(7),
                "done": n(8),
                "error": n(9),
                "running": n(10),
                "serviceSummaries": summaries.get(&id).cloned().unwrap_or_default(),
                "createdEpoch": n(13),
                "lastDeployAt": r.get::<String, _>(11),
            })
        })
        .collect();
    Ok(Json(json!({"projects": out})))
}

pub async fn project(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    if let Some(list) = actor.projects()
        && !list.iter().any(|p| p == &id)
    {
        return Err(AppError::NotFound);
    }
    let project = sqlx::query(
        r#"select name, coalesce(description, '') from project
           where "projectId" = $1 and "organizationId" = $2"#,
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let envs = sqlx::query(
        r#"select "environmentId", name, coalesce("isDefault", false) from environment
           where "projectId" = $1 and ($2::text[] is null or "environmentId" = any($2))
           order by "createdAt""#,
    )
    .bind(&id)
    .bind(actor.environments())
    .fetch_all(&app.pool)
    .await?;
    let services = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES})
           select svc."environmentId", svc.kind, svc.id, svc.name, coalesce(t.status, ''),
             coalesce(s.name, 'This server'),
             coalesce(
               (select host from domain d where d."applicationId" = svc.id order by host limit 1),
               (select host from domain d where d."composeId" = svc.id order by host limit 1), ''),
             coalesce(
               (select extract(epoch from a."createdAt"::timestamptz) from application a where a."applicationId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from compose a where a."composeId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from postgres a where a."postgresId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from mysql a where a."mysqlId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from mariadb a where a."mariadbId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from mongo a where a."mongoId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from redis a where a."redisId" = svc.id),
               (select extract(epoch from a."createdAt"::timestamptz) from libsql a where a."libsqlId" = svc.id), 0)::bigint
           from svc join environment e on e."environmentId" = svc."environmentId"
             left join statuses t on t.id = svc.id
             left join server s on s."serverId" = svc."serverId"
           where e."projectId" = $1 and ($2::text[] is null or svc.id = any($2))
           order by lower(svc.name)"#
    )))
    .bind(&id)
    .bind(actor.services())
    .fetch_all(&app.pool)
    .await?;
    let environments: Vec<Value> = envs
        .iter()
        .map(|e| {
            let eid: String = e.get(0);
            json!({
                "id": eid,
                "name": e.get::<String, _>(1),
                "isDefault": e.get::<bool, _>(2),
                "services": services.iter().filter(|s| s.get::<String, _>(0) == eid).map(|s| {
                    json!({
                        "id": s.get::<String, _>(2),
                        "kind": s.get::<String, _>(1),
                        "name": s.get::<String, _>(3),
                        "status": s.get::<String, _>(4),
                        "server": s.get::<String, _>(5),
                        "domain": s.get::<String, _>(6),
                        "createdEpoch": s.get::<i64, _>(7),
                    })
                }).collect::<Vec<_>>(),
            })
        })
        .collect();
    Ok(Json(json!({
        "id": id,
        "name": project.get::<String, _>(0),
        "description": project.get::<String, _>(1),
        "environments": environments,
    })))
}

#[derive(Deserialize, Default)]
pub struct JobsQuery {
    #[serde(default)]
    limit: Option<i64>,
}

pub async fn jobs(
    State(app): State<App>,
    actor: Actor,
    Query(q): Query<JobsQuery>,
) -> AppResult<Json<Value>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let rows = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}) select j.id, j.title, j.status, j.user_email, to_char(j.created_at at time zone 'utc', 'YYYY-MM-DD HH24:MI'), extract(epoch from coalesce(j.finished_at,now())-j.created_at)::bigint, coalesce(srv.name,'This server'), p.name, e.name, extract(epoch from j.created_at)::bigint
         from opendeploy.job j left join deployment d on d."logPath" = 'job:' || j.id
         left join svc on svc.id = coalesce(d."applicationId",d."composeId")
         left join server srv on srv."serverId" = svc."serverId"
         left join environment e on e."environmentId" = svc."environmentId"
         left join project p on p."projectId" = e."projectId"
         where j.organization_id = $1 and {visible} order by j.created_at desc limit $4"#,
        visible = crate::jobs::VISIBLE
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .bind(&actor.email)
    .bind(limit)
    .fetch_all(&app.pool)
    .await?;
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>(0),
                "title": r.get::<String, _>(1),
                "status": r.get::<String, _>(2),
                "email": r.get::<String, _>(3),
                "server": r.get::<String, _>(6),
                "project": r.get::<Option<String>, _>(7),
                "environment": r.get::<Option<String>, _>(8),
                "startedEpoch": r.get::<i64, _>(9),
                "durationSeconds": r.get::<i64, _>(5),
            })
        })
        .collect();
    Ok(Json(json!({"jobs": out})))
}

#[derive(Deserialize, Default)]
pub struct OverviewQuery {
    #[serde(default)]
    view: String,
    #[serde(default)]
    q: String,
}

pub async fn overview(
    State(app): State<App>,
    actor: Actor,
    Query(q): Query<OverviewQuery>,
) -> AppResult<Json<Value>> {
    Ok(Json(
        crate::overview::json(&app, &actor, &q.view, &q.q).await?,
    ))
}

fn service_table(kind: &str) -> AppResult<&'static str> {
    match kind {
        "application" => Ok("application"),
        "compose" => Ok("compose"),
        "postgres" => Ok("postgres"),
        "mysql" => Ok("mysql"),
        "mariadb" => Ok("mariadb"),
        "mongo" => Ok("mongo"),
        "redis" => Ok("redis"),
        "libsql" => Ok("libsql"),
        _ => Err(AppError::NotFound),
    }
}

pub async fn service_detail(
    State(app): State<App>,
    actor: Actor,
    Path((kind, id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let table = service_table(&kind)?;
    let s = crate::swarm::load(&app, &actor, table, &id).await?;
    let server_id = s.server_id().to_string();
    let server = if server_id == "local" {
        "This server".to_string()
    } else {
        let name: Option<String> = sqlx::query_scalar(
            r#"select name from server where "serverId" = $1 and "organizationId" = $2"#,
        )
        .bind(&server_id)
        .bind(&actor.org_id)
        .fetch_optional(&app.pool)
        .await?;
        name.unwrap_or_else(|| "This server".to_string())
    };
    let status = [
        s.text("applicationStatus"),
        s.text("composeStatus"),
        s.row["status"].as_str().unwrap_or(""),
    ]
    .into_iter()
    .find(|v| !v.is_empty())
    .unwrap_or("")
    .to_string();
    let name = s.name().to_string();
    let app_name = s.text("appName").to_string();
    let source_type = s.text("sourceType").to_string();
    let project = json!({"id": s.project.id, "name": s.project.name});
    let environment = json!({"id": s.environment.id, "name": s.environment.name});
    let mut fields = s.row.clone();
    if let Some(obj) = fields.as_object_mut() {
        obj.insert("env".to_string(), json!(s.env));
        if let Ok(v) = crate::swarm::decrypt(s.row["buildArgs"].as_str()) {
            obj.insert("buildArgs".to_string(), json!(v));
        }
        if let Ok(v) = crate::swarm::decrypt(s.row["buildSecrets"].as_str()) {
            obj.insert("buildSecrets".to_string(), json!(v));
        }
        if table == "application"
            && let Ok(found) = crate::auto::known(&app, &s.id).await
        {
            obj.insert("services".to_string(), json!(found.services));
        }
        if (table == "application" || table == "compose")
            && let Ok(domains) = sqlx::query_scalar::<_, Value>(
                r#"select coalesce(jsonb_agg(to_jsonb(d) order by "createdAt"), '[]') from domain d where $1 in ("applicationId", "composeId")"#,
            )
            .bind(&s.id)
            .fetch_one(&app.pool)
            .await
        {
            obj.insert("domains".to_string(), domains);
        }
    }
    Ok(Json(json!({
        "kind": table,
        "id": s.id,
        "name": name,
        "appName": app_name,
        "status": status,
        "serverId": server_id,
        "server": server,
        "project": project,
        "environment": environment,
        "sourceType": source_type,
        "fields": fields,
    })))
}

pub async fn servers(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let rows = sqlx::query(
        r#"select "serverId", name, username || '@' || "ipAddress" || ':' || port, "serverType"::text,
                  exists(select 1 from opendeploy.managed_access where server_id = "serverId" and mode = 'monitor')
           from server where "organizationId" = $1 order by "createdAt""#,
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let mut out: Vec<Value> = Vec::new();
    if actor.local {
        out.push(json!({
            "id": "local",
            "name": "This server",
            "address": "The machine OpenDeploy runs on",
            "status": "done",
            "local": true,
            "serverType": "deploy",
            "type": "deploy",
            "watched": false,
        }));
    }
    out.extend(rows.iter().map(|r| {
        let watched: bool = r.get(4);
        json!({
            "id": r.get::<String, _>(0),
            "name": r.get::<String, _>(1),
            "address": r.get::<String, _>(2),
            "status": if watched { "monitor" } else { "unknown" },
            "local": false,
            "serverType": r.get::<String, _>(3),
            "type": r.get::<String, _>(3),
            "watched": watched,
        })
    }));
    Ok(Json(json!({"servers": out})))
}

async fn latest_load(app: &App, server: &str) -> AppResult<Value> {
    let row = sqlx::query(
        r#"select l.cpu, l.memory, l.disk, l.received, l.sent,
                  to_char(l.at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
                  extract(epoch from l.at)::bigint
           from opendeploy.load l where l.server_id = $1 order by l.at desc limit 1"#,
    )
    .bind(server)
    .fetch_optional(&app.pool)
    .await?;
    Ok(match row {
        Some(r) => json!({
            "cpu": r.get::<f32, _>(0),
            "memory": r.get::<f32, _>(1),
            "disk": r.get::<f32, _>(2),
            "received": r.get::<Option<f32>, _>(3),
            "sent": r.get::<Option<f32>, _>(4),
            "at": r.get::<String, _>(5),
            "atEpoch": r.get::<i64, _>(6),
        }),
        None => Value::Null,
    })
}

pub async fn server_detail(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (name, address, server_type, watched, local) = if id == "local" {
        if !actor.local {
            return Err(AppError::NotFound);
        }
        (
            "This server".to_string(),
            "The machine OpenDeploy runs on".to_string(),
            "deploy".to_string(),
            false,
            true,
        )
    } else {
        let row = sqlx::query(
            r#"select name, username || '@' || "ipAddress" || ':' || port, "serverType"::text,
                      exists(select 1 from opendeploy.managed_access where server_id = "serverId" and mode = 'monitor')
               from server where "serverId" = $1 and "organizationId" = $2"#,
        )
        .bind(&id)
        .bind(&actor.org_id)
        .fetch_optional(&app.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        (
            row.get::<String, _>(0),
            row.get::<String, _>(1),
            row.get::<String, _>(2),
            row.get::<bool, _>(3),
            false,
        )
    };
    let builds = crate::jobs::builds_at_once(&app, &id).await?;
    let load = latest_load(&app, &id).await?;
    Ok(Json(json!({
        "id": id,
        "name": name,
        "address": address,
        "serverType": &server_type,
        "type": server_type,
        "watched": watched,
        "local": local,
        "buildsConcurrency": builds,
        "load": load,
    })))
}

#[derive(Deserialize, Default)]
pub struct HoursQuery {
    #[serde(default)]
    hours: Option<i32>,
}

fn hours(q: &HoursQuery) -> i32 {
    q.hours.unwrap_or(1).clamp(1, 720)
}

pub async fn monitoring_server(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
    Query(q): Query<HoursQuery>,
) -> AppResult<Json<Value>> {
    crate::servers::open(&app, &actor, &id).await?;
    Ok(Json(
        crate::monitor::json(&app, &id, None, hours(&q)).await?,
    ))
}

pub async fn monitoring_service(
    State(app): State<App>,
    actor: Actor,
    Path((kind, id)): Path<(String, String)>,
    Query(q): Query<HoursQuery>,
) -> AppResult<Json<Value>> {
    let table = service_table(&kind)?;
    let s = crate::swarm::load(&app, &actor, table, &id).await?;
    Ok(Json(
        crate::monitor::json(&app, s.server_id(), Some(s.app_name()?), hours(&q)).await?,
    ))
}

// templates::Entry fields other than `tags` are private, so entries are read through their
// serialized form; the compose file fetch is private too, so its URL logic is repeated here.
static TEMPLATE_HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("opendeploy")
        .build()
        .expect("valid HTTP client")
});

async fn template_entries() -> AppResult<Vec<Value>> {
    let entries = serde_json::to_value(crate::templates::entries().await?)
        .map_err(|e| AppError::Internal(e.into()))?;
    Ok(entries.as_array().cloned().unwrap_or_default())
}

async fn template_file(id: &str) -> AppResult<String> {
    let path = format!("blueprints/{id}/docker-compose.yml");
    let base = std::env::var("TEMPLATES_URL")
        .unwrap_or_else(|_| "https://templates.dokploy.com".to_string());
    let url = format!("{}/{path}", base.trim_end_matches('/'));
    let fail = |e: reqwest::Error| {
        AppError::Remote(format!("The template could not be loaded from {url}: {e}"))
    };
    let mut response = TEMPLATE_HTTP
        .get(&url)
        .send()
        .await
        .map_err(|e| fail(e))?
        .error_for_status()
        .map_err(|e| fail(e))?;
    let mut body = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|e| fail(e))? {
        body.extend_from_slice(&part);
        if body.len() > 8 * 1024 * 1024 {
            return Err(AppError::Remote("the answer is too large".to_string()));
        }
    }
    String::from_utf8(body)
        .map_err(|_| AppError::Remote(format!("The template file {path} is not text.")))
}

fn template_tags(entry: &Value) -> Value {
    if entry["tags"].is_array() {
        entry["tags"].clone()
    } else {
        json!([])
    }
}

pub async fn templates(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let marked = crate::templates::bookmarks(&app, &actor).await?;
    let mut entries: Vec<Value> = template_entries()
        .await?
        .into_iter()
        .filter(|e| is_docker_name(e["id"].as_str().unwrap_or("")))
        .collect();
    entries.sort_by_key(|e| !marked.contains(&e["id"].as_str().unwrap_or("").to_string()));
    let out: Vec<Value> = entries
        .iter()
        .map(|e| {
            let id = e["id"].as_str().unwrap_or("");
            json!({
                "id": id,
                "name": e["name"].as_str().unwrap_or(""),
                "description": e["description"].as_str().unwrap_or(""),
                "tags": template_tags(e),
                "bookmarked": marked.iter().any(|m| m == id),
            })
        })
        .collect();
    Ok(Json(json!({"templates": out})))
}

pub async fn template(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    if !is_docker_name(&id) {
        return Err(AppError::NotFound);
    }
    let entry = template_entries()
        .await?
        .into_iter()
        .find(|e| e["id"].as_str() == Some(id.as_str()))
        .ok_or(AppError::NotFound)?;
    let file = template_file(&id).await?;
    let bookmarked = crate::templates::bookmarks(&app, &actor)
        .await?
        .iter()
        .any(|m| m == &id);
    Ok(Json(json!({
        "id": id,
        "name": entry["name"].as_str().unwrap_or(""),
        "description": entry["description"].as_str().unwrap_or(""),
        "tags": template_tags(&entry),
        "bookmarked": bookmarked,
        "file": file,
    })))
}

pub async fn job_detail(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let crate::jobs::Snapshot {
        title,
        status,
        output,
    } = crate::jobs::load(&app, &actor, &id).await?;
    let timing = sqlx::query(
        "select user_email, extract(epoch from created_at)::bigint, extract(epoch from finished_at)::bigint, extract(epoch from coalesce(finished_at, now()) - created_at)::bigint from opendeploy.job where id = $1 and organization_id = $2",
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let output_tail: String = output
        .chars()
        .skip(output.chars().count().saturating_sub(4000))
        .collect();
    Ok(Json(json!({
        "id": id,
        "title": title,
        "status": status,
        "email": timing.get::<String, _>(0),
        "createdEpoch": timing.get::<i64, _>(1),
        "finishedEpoch": timing.get::<Option<i64>, _>(2),
        "durationSeconds": timing.get::<i64, _>(3),
        "outputTail": output_tail,
    })))
}

#[derive(Deserialize, Default)]
pub struct SearchQuery {
    #[serde(default)]
    q: String,
}

pub async fn search(
    State(app): State<App>,
    actor: Actor,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<Value>> {
    let q = q.q.trim().to_string();
    if q.is_empty() {
        return Ok(Json(json!({"projects": [], "services": []})));
    }
    let projects = sqlx::query(
        r#"select "projectId", name, coalesce(description, '') from project
           where "organizationId" = $1 and ($2::text[] is null or "projectId" = any($2))
             and position(lower($3) in lower(concat_ws(' ', name, description))) > 0
           order by name limit 20"#,
    )
    .bind(&actor.org_id)
    .bind(actor.projects())
    .bind(&q)
    .fetch_all(&app.pool)
    .await?;
    let services = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES})
           select s.kind, s.id, s.name, p.name, e.name, coalesce(t.status, '')
           from svc s left join statuses t on t.id = s.id join environment e using ("environmentId") join project p using ("projectId")
           where s."organizationId" = $1 and ($2::text[] is null or s.id = any($2))
             and (position(lower($3) in lower(concat_ws(' ', s.name, s."appName", s.id))) > 0
               or exists (select 1 from domain d where s.id in (d."applicationId", d."composeId") and position(lower($3) in lower(d.host)) > 0))
           order by s.name, s.id limit 20"#
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .bind(&q)
    .fetch_all(&app.pool)
    .await?;
    Ok(Json(json!({
        "projects": projects.iter().map(|r| json!({
            "id": r.get::<String, _>(0),
            "name": r.get::<String, _>(1),
            "description": r.get::<String, _>(2),
        })).collect::<Vec<_>>(),
        "services": services.iter().map(|r| json!({
            "kind": r.get::<String, _>(0),
            "id": r.get::<String, _>(1),
            "name": r.get::<String, _>(2),
            "project": r.get::<String, _>(3),
            "environment": r.get::<String, _>(4),
            "status": r.get::<String, _>(5),
        })).collect::<Vec<_>>(),
    })))
}

// docker::rows/field are private and docker::show renders HTML, so its exec + JSON-lines parse is repeated here.
fn docker_field(row: &Value, name: &str) -> String {
    row[name].as_str().unwrap_or("").to_string()
}

async fn docker_list(
    app: &App,
    actor: &Actor,
    id: &str,
    script: &str,
) -> AppResult<(String, Vec<Value>)> {
    let (_, target) = crate::servers::open(app, actor, id).await?;
    let text = target.root(script).await?.ok()?;
    let rows = text
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    Ok((text, rows))
}

pub async fn docker_containers(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (raw, rows) = docker_list(
        &app,
        &actor,
        &id,
        "command -v docker >/dev/null || { echo 'Docker is not installed.' >&2; exit 1; }\ndocker ps -a --format '{{json .}}'",
    )
    .await?;
    if rows.is_empty() && !raw.trim().is_empty() {
        return Ok(Json(json!({"items": [], "raw": raw})));
    }
    let items: Vec<Value> = rows
        .iter()
        .map(|c| {
            let name = docker_field(c, "Names");
            json!({
                "id": docker_field(c, "ID"),
                "name": name.trim_start_matches('/'),
                "image": docker_field(c, "Image"),
                "status": docker_field(c, "Status"),
                "state": docker_field(c, "State"),
                "createdAt": docker_field(c, "CreatedAt"),
                "ports": docker_field(c, "Ports"),
                "raw": c.clone(),
            })
        })
        .collect();
    Ok(Json(json!({"items": items})))
}

pub async fn docker_images(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (raw, rows) = docker_list(
        &app,
        &actor,
        &id,
        "command -v docker >/dev/null || { echo 'Docker is not installed.' >&2; exit 1; }\ndocker images --format '{{json .}}'",
    )
    .await?;
    if rows.is_empty() && !raw.trim().is_empty() {
        return Ok(Json(json!({"items": [], "raw": raw})));
    }
    let items: Vec<Value> = rows
        .iter()
        .map(|i| {
            let repository = docker_field(i, "Repository");
            let tag = docker_field(i, "Tag");
            let name = if repository == "<none>" || tag == "<none>" {
                docker_field(i, "ID")
            } else {
                format!("{repository}:{tag}")
            };
            json!({
                "id": docker_field(i, "ID"),
                "name": name.clone(),
                "image": name,
                "repository": repository,
                "tag": tag,
                "digest": docker_field(i, "Digest"),
                "size": docker_field(i, "Size"),
                "createdSince": docker_field(i, "CreatedSince"),
                "createdAt": docker_field(i, "CreatedAt"),
                "raw": i.clone(),
            })
        })
        .collect();
    Ok(Json(json!({"items": items})))
}

pub async fn docker_volumes(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (raw, rows) = docker_list(
        &app,
        &actor,
        &id,
        "command -v docker >/dev/null || { echo 'Docker is not installed.' >&2; exit 1; }\ndocker volume ls --format '{{json .}}'",
    )
    .await?;
    if rows.is_empty() && !raw.trim().is_empty() {
        return Ok(Json(json!({"items": [], "raw": raw})));
    }
    let items: Vec<Value> = rows
        .iter()
        .map(|v| {
            let name = docker_field(v, "Name");
            json!({
                "id": name.clone(),
                "name": name,
                "driver": docker_field(v, "Driver"),
                "scope": docker_field(v, "Scope"),
                "mountpoint": docker_field(v, "Mountpoint"),
                "labels": v["Labels"].clone(),
                "raw": v.clone(),
            })
        })
        .collect();
    Ok(Json(json!({"items": items})))
}

pub async fn server_networks(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    crate::servers::open(&app, &actor, &id).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        r#"select to_jsonb(n) from network n where "organizationId" = $1 and coalesce("serverId", 'local') = $2 order by name"#,
    )
    .bind(&actor.org_id)
    .bind(&id)
    .fetch_all(&app.pool)
    .await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "id": row["networkId"].clone(),
                "name": row["name"].clone(),
                "driver": row["driver"].clone(),
                "overlay": row["driver"] == "overlay",
                "internal": row["internal"].clone(),
                "attachable": row["attachable"].clone(),
                "enableIPv4": row["enableIPv4"].clone(),
                "enableIPv6": row["enableIPv6"].clone(),
                "mtu": row["mtu"].clone(),
                "ipam": row["ipam"].clone(),
                "dockerId": row["dockerId"].clone(),
                "serverId": row["serverId"].clone(),
            })
        })
        .collect();
    Ok(Json(json!({"items": items})))
}

pub async fn server_security(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    Ok(Json(crate::checks::json(&app, &actor, &id).await?))
}

pub async fn server_health(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let health = crate::health::json(&app, &actor, &id, 24).await?;
    let num = |v: &Value| v.as_u64().unwrap_or(0);
    let share = |used: u64, total: u64| (used * 100).checked_div(total).unwrap_or(0);
    let level = |percent: u64| {
        if percent >= 90 {
            "error"
        } else if percent >= 70 {
            "warn"
        } else {
            "ok"
        }
    };
    let mut items: Vec<Value> = Vec::new();
    let (mem_used, mem_total) = (
        num(&health["resources"]["memUsedBytes"]),
        num(&health["resources"]["memTotalBytes"]),
    );
    items.push(json!({
        "name": "Memory",
        "status": level(share(mem_used, mem_total)),
        "detail": format!("{mem_used} of {mem_total} bytes ({}%)", share(mem_used, mem_total)),
    }));
    let (disk_used, disk_total) = (
        num(&health["disk"]["usedBytes"]),
        num(&health["disk"]["totalBytes"]),
    );
    items.push(json!({
        "name": "Disk",
        "status": level(share(disk_used, disk_total)),
        "detail": format!("{disk_used} of {disk_total} bytes ({}%)", share(disk_used, disk_total)),
    }));
    let reserved = num(&health["reservation"]["memoryReservedBytes"]);
    items.push(json!({
        "name": "Memory reserved by services",
        "status": level(share(reserved, mem_total)),
        "detail": format!("{reserved} of {mem_total} bytes ({}%)", share(reserved, mem_total)),
    }));
    let (watchers, most) = (
        num(&health["inotify"]["currentInstances"]),
        num(&health["inotify"]["maxInstances"]),
    );
    let errors: Vec<&str> = health["daemonErrors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let watch_problem = share(watchers, most) >= 70
        || errors.iter().any(|e| {
            let e = e.to_lowercase();
            e.contains("inotify") || e.contains("too many open")
        });
    items.push(json!({
        "name": "File watchers",
        "status": if watch_problem { "error" } else { level(share(watchers, most)) },
        "detail": format!("{watchers} open on the whole server, {most} allowed for each user, {} watched files", num(&health["inotify"]["maxWatches"])),
    }));
    for n in health["dockerNetworks"]["usage"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let used = num(&n["containersInUse"]);
        let subnet = n["subnet"].as_str().unwrap_or("");
        let driver = n["driver"].as_str().unwrap_or("");
        let detail = match (n["capacity"].as_u64(), n["percentUsed"].as_u64()) {
            (Some(capacity), Some(percent)) => {
                format!("{used} of {capacity} addresses ({percent}%) in {subnet} ({driver})")
            }
            (Some(capacity), None) => {
                format!("{used} of {capacity} addresses in {subnet} ({driver})")
            }
            _ => format!("{used} addresses in {subnet} ({driver})"),
        };
        items.push(json!({
            "name": n["name"].as_str().unwrap_or(""),
            "status": n["percentUsed"].as_u64().map_or("unknown", level),
            "detail": detail,
        }));
    }
    if errors.is_empty() {
        items.push(json!({
            "name": "Docker daemon errors",
            "status": "ok",
            "detail": "Nothing found about memory, disk, addresses or open files in the last 24 hours.",
        }));
    } else {
        items.push(json!({
            "name": "Docker daemon errors",
            "status": "error",
            "detail": errors.join("\n"),
        }));
    }
    Ok(Json(json!({"items": items})))
}

#[derive(Deserialize, Default)]
pub struct ServerFilesQuery {
    #[serde(default)]
    path: String,
}

// files::Place/inspect/entries are private, so its path normalisation, stat format and record parsing are repeated here for the server itself.
pub async fn server_files(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
    Query(q): Query<ServerFilesQuery>,
) -> AppResult<Json<Value>> {
    let (_, target) = crate::servers::open(&app, &actor, &id).await?;
    if q.path.contains('\0') || q.path.len() > 4096 {
        return crate::error::bad("That path is not valid.");
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in q.path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    let path = format!("/{}", parts.join("/"));
    let script = format!(
        "p={}\n[ -d \"$p\" ] || {{ echo 'This is not a folder.' >&2; exit 1; }}\ncd \"$p\" && find . -mindepth 1 -maxdepth 1 -exec stat -c '\x1e%f|%s|%a|%U:%G|%Y|%n' {{}} + 2>/dev/null || :",
        crate::util::quote(&path)
    );
    let text = target.root(&script).await?.ok()?;
    const FOLDER: u32 = 0o040000;
    let mut entries: Vec<(String, bool, u64, i64)> = Vec::new();
    for record in text.split('\x1e').skip(1) {
        let mut fields = record.strip_suffix('\n').unwrap_or(record).splitn(6, '|');
        let Some(kind) = fields.next().and_then(|k| u32::from_str_radix(k, 16).ok()) else {
            continue;
        };
        let Some(size) = fields.next().and_then(|s| s.parse().ok()) else {
            continue;
        };
        let _ = fields.next();
        let _ = fields.next();
        let Some(modified) = fields.next().and_then(|s| s.parse().ok()) else {
            continue;
        };
        let Some(name) = fields.next() else {
            continue;
        };
        entries.push((
            name.trim_start_matches("./").to_string(),
            (kind & 0o170000) == FOLDER,
            size,
            modified,
        ));
    }
    entries.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase()))
    });
    let entries: Vec<Value> = entries
        .into_iter()
        .map(|(name, is_dir, size, modified)| {
            json!({"name": name, "isDir": is_dir, "size": size, "modified": modified})
        })
        .collect();
    Ok(Json(json!({"path": path, "entries": entries})))
}

pub async fn service_previews(
    State(app): State<App>,
    actor: Actor,
    Path((kind, id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    if service_table(&kind)? != "application" {
        return Err(AppError::NotFound);
    }
    let _loaded = crate::swarm::load(&app, &actor, "application", &id).await?;
    let rows = sqlx::query(
        r#"select p."previewDeploymentId", p."pullRequestNumber", p."pullRequestTitle", p."pullRequestURL", p.branch,
             p."previewStatus"::text, left(p."createdAt", 16), to_jsonb(d)
           from preview_deployments p left join domain d on d."domainId" = p."domainId"
           where p."applicationId" = $1 order by p."createdAt" desc"#,
    )
    .bind(&id)
    .fetch_all(&app.pool)
    .await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|p| {
            let domain = p.get::<Option<Value>, _>(7).unwrap_or_default();
            let scheme = if domain["https"] == true {
                "https"
            } else {
                "http"
            };
            let url = format!(
                "{scheme}://{}{}",
                domain["host"].as_str().unwrap_or(""),
                domain["path"].as_str().unwrap_or("/")
            );
            json!({
                "id": p.get::<String, _>(0),
                "pullRequestNumber": p.get::<String, _>(1),
                "pullRequestTitle": p.get::<String, _>(2),
                "pullRequestURL": p.get::<String, _>(3),
                "branch": p.get::<String, _>(4),
                "status": p.get::<String, _>(5),
                "createdAt": p.get::<String, _>(6),
                "url": url,
                "domain": domain,
            })
        })
        .collect();
    Ok(Json(json!({"items": items})))
}

pub async fn service_patches(
    State(app): State<App>,
    actor: Actor,
    Path((kind, id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let table = service_table(&kind)?;
    if !matches!(table, "application" | "compose") {
        return Err(AppError::NotFound);
    }
    let _loaded = crate::swarm::load(&app, &actor, table, &id).await?;
    let rows = sqlx::query(AssertSqlSafe(format!(
        r#"select "patchId", "filePath", enabled from patch where "{table}Id" = $1 order by "filePath""#
    )))
    .bind(&id)
    .fetch_all(&app.pool)
    .await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<String, _>(0),
                "file": r.get::<String, _>(1),
                "enabled": r.get::<bool, _>(2),
            })
        })
        .collect();
    Ok(Json(json!({"items": items})))
}
