//! Docker, the proxy and the machine itself, in the shapes that the interface shows.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Utc};
use serde_json::{Map, Value, json};
use sqlx::AssertSqlSafe;

use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::exec::Target;
use crate::runs::SERVICES;
use crate::util::{is_docker_name, quote};
use crate::{App, mcp, networks, requests, servers, web_files};

const LINE: &str = "--format '{{json .}}'";

pub async fn run(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Option<Value>> {
    Ok(Some(match name {
        "docker.getContainers" => {
            let rows = public(app, actor, name, i, &["serverId"]).await?;
            let server = own_server(i);
            list(&rows, |r| {
                let mut c = container(r);
                c["image"] = r["Image"].clone();
                c["ports"] = r["Ports"].clone();
                c["serverId"] = server.clone();
                c
            })
        }
        "docker.getContainersByAppNameMatch" => {
            let target = of_service(app, actor, i).await?;
            let service = app_name(i)?;
            if i.text("appType") == "stack" {
                running_tasks(&target, &service).await?
            } else {
                let labels = match i.text("appType").as_str() {
                    "docker-compose" => "com.docker.compose.project",
                    _ => {
                        "com.docker.swarm.service.name com.docker.compose.project com.docker.stack.namespace"
                    }
                };
                containers(&target, &service, labels, "-a").await?
            }
        }
        "docker.getContainersByAppLabel" => {
            let target = of_service(app, actor, i).await?;
            let labels = match i.text("type").as_str() {
                "swarm" => "com.docker.swarm.service.name",
                "standalone" => "",
                _ => "com.docker.compose.project",
            };
            containers(&target, &app_name(i)?, labels, "").await?
        }
        "docker.getServiceContainersByAppName" | "docker.getStackContainersByAppName" => {
            let kind = if name.contains("Stack") {
                "stack"
            } else {
                "service"
            };
            let target = of_service(app, actor, i).await?;
            let rows = lines(
                &target,
                &format!(
                    "docker {kind} ps --no-trunc {LINE} {} 2>/dev/null || true",
                    quote(&app_name(i)?)
                ),
            )
            .await?;
            list(&rows, |r| {
                json!({
                    "containerId": r["ID"], "name": r["Name"], "node": r["Node"], "error": r["Error"],
                    "state": text(&r["DesiredState"]).to_lowercase(), "currentState": r["CurrentState"],
                })
            })
        }
        "docker.getEvents" => {
            let server = i.server();
            api::allow(actor, name, &server, i)?;
            let (_, target) = crate::servers::reach(app, actor, &server).await?;
            let minutes = i.number("minutes", 15)?.clamp(1, 1440) as u32;
            let events = crate::docker::events_of(&target, minutes, true);
            json!({
                "events": crate::servers::looking(events).await?,
                "fetchedAt": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            })
        }
        "docker.getServerHealth" => health(app, actor, i).await?,
        "dockerDiskUsage.getBuildCache" => {
            let rows = public(app, actor, name, i, &["serverId"]).await?;
            list(&rows, |r| {
                let is = |key: &str| r[key] == true || r[key] == "true";
                let uses = r["UsageCount"]
                    .as_u64()
                    .unwrap_or_else(|| text(&r["UsageCount"]).parse().unwrap_or(0));
                json!({
                    "id": r["ID"], "type": r["CacheType"], "description": r["Description"],
                    "size": r["Size"], "sizeBytes": bytes(text(&r["Size"])).round() as u64,
                    "createdSince": r["CreatedSince"], "lastUsedSince": r["LastUsedSince"],
                    "usageCount": uses, "shared": is("Shared"), "inUse": is("InUse"),
                })
            })
        }
        "dockerDiskUsage.getDiskUsage" => {
            let rows = public(app, actor, name, i, &["serverId"]).await?;
            list(&rows, |r| {
                let number = |key: &str| text(&r[key]).parse::<u64>().unwrap_or(0);
                json!({
                    "type": r["Type"], "size": r["Size"], "reclaimable": r["Reclaimable"],
                    "totalCount": number("TotalCount"), "active": number("Active"), "sizeBytes": bytes(text(&r["Size"])),
                })
            })
        }
        "cluster.getNodes" => {
            api::allow(actor, name, "", i)?;
            let (_, target) = servers::open(app, actor, &i.server()).await?;
            lines(&target, "docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{json .}}'").await?
        }
        "network.networksToSync" => {
            api::allow(actor, name, "", i)?;
            let server = i.server();
            let (_, target) = servers::open(app, actor, &server).await?;
            networks::differences(app, &target, &actor.org_id, &server).await?
        }
        "settings.readDirectories" => tree(
            &names(&public(app, actor, name, i, &["serverId"]).await?),
            web_files::ROOT,
        ),
        "settings.checkGPUStatus" => {
            let gpu = public(app, actor, name, i, &["serverId"]).await?;
            graphics(&gpu)
        }
        "settings.getTraefikOverview" => {
            let mut all = public(app, actor, name, i, &["serverId"]).await?;
            let version = text(&all["image"])
                .rsplit_once(":v")
                .map(|(_, v)| v.to_string());
            all["currentVersion"] = version.into();
            all["isUpdating"] = false.into();
            all["lastUpdateError"] = Value::Null;
            all
        }
        "settings.readStats" | "settings.readStatsLogs" => request_log(app, actor, name, i).await?,
        "settings.getWebServerSettings" => web_server(app, actor, i).await?,
        "domain.restriction" => Value::Null,
        _ => return Ok(None),
    }))
}

/// What the public API answers to the fields it knows.
pub async fn public(
    app: &App,
    actor: &Actor,
    name: &str,
    i: &Input,
    fields: &[&str],
) -> AppResult<Value> {
    let fields: Map<String, Value> = fields
        .iter()
        .filter(|f| i.has(f))
        .map(|f| (f.to_string(), i.object(f)))
        .collect();
    api::call(
        app.clone(),
        actor.clone(),
        name,
        Input::new(fields),
        Some(true),
    )
    .await
}

fn own_server(i: &Input) -> Value {
    Some(i.server()).filter(|s| s != "local").into()
}

pub fn text(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

pub fn list(rows: &Value, shape: impl Fn(&Value) -> Value) -> Value {
    rows.as_array().into_iter().flatten().map(shape).collect()
}

fn names(rows: &Value) -> Vec<String> {
    let rows = rows.as_array().into_iter().flatten();
    rows.map(|r| text(r).to_string()).collect()
}

async fn lines(target: &Target, script: &str) -> AppResult<Value> {
    let out = target.root(script).await?.ok()?;
    Ok(out
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .collect())
}

fn app_name(i: &Input) -> AppResult<String> {
    let name = i.text("appName");
    if !is_docker_name(&name) {
        return bad("That is not a valid name.");
    }
    Ok(name)
}

/// The machine that the containers of `appName` run on. Members who may not use Docker as a whole
/// still see the containers of their own services.
async fn of_service(app: &App, actor: &Actor, i: &Input) -> AppResult<Target> {
    let server = i.server();
    if let Err(refusal) = api::allow(actor, "docker.getContainersByAppNameMatch", "", i) {
        let own: bool = sqlx::query_scalar(AssertSqlSafe(format!(
            r#"with svc as ({SERVICES}) select exists (
                 select 1 from svc left join preview_deployments p on p."applicationId" = svc.id
                 where svc."organizationId" = $1 and svc.id = any($2) and coalesce(svc."serverId", 'local') = $3
                   and $4 in (svc."appName", p."appName"))"#
        )))
        .bind(&actor.org_id)
        .bind(actor.services())
        .bind(&server)
        .bind(i.text("appName"))
        .fetch_one(&app.pool)
        .await?;
        if !own {
            return Err(refusal);
        }
    }
    Ok(servers::reach(app, actor, &server).await?.1)
}

fn container(r: &Value) -> Value {
    let id: String = text(&r["ID"]).chars().take(12).collect();
    let name = text(&r["Names"]).split(',').next().unwrap_or("");
    json!({"containerId": id, "name": name, "state": r["State"], "status": r["Status"]})
}

/// Containers with one of the labels or exactly this name, the newest first.
async fn containers(target: &Target, name: &str, labels: &str, all: &str) -> AppResult<Value> {
    let (own, exact) = (quote(name), quote(&format!("name=^/?{name}$")));
    let rows = lines(
        target,
        &format!(
            r#"for label in {labels}; do docker ps {all} --filter label=$label={own} {LINE}; done
docker ps {all} --filter {exact} {LINE}"#
        ),
    )
    .await?;
    let mut rows = rows.as_array().cloned().unwrap_or_default();
    rows.sort_by(|a, b| {
        let key = |r: &Value| {
            (
                text(&r["CreatedAt"]).to_string(),
                text(&r["ID"]).to_string(),
            )
        };
        key(b).cmp(&key(a))
    });
    rows.dedup_by(|a, b| a["ID"] == b["ID"]);
    Ok(rows.iter().map(container).collect())
}

/// The tasks of a stack that should run, on whichever machine of the Swarm they are.
async fn running_tasks(target: &Target, stack: &str) -> AppResult<Value> {
    let stack = quote(stack);
    let filter = "--no-trunc --filter desired-state=running";
    let out = target
        .root(&format!(
            r#"docker stack ps {stack} {filter} {LINE} 2>/dev/null
echo --containers--
docker stack ps {stack} -q {filter} 2>/dev/null | xargs -r docker inspect --format '{{{{.ID}}}} {{{{with .Status.ContainerStatus}}}}{{{{.ContainerID}}}}{{{{end}}}}' 2>/dev/null
true"#
        ))
        .await?
        .ok()?;
    let (tasks, ids) = out.split_once("--containers--").unwrap_or((&out, ""));
    let ids: HashMap<&str, &str> = ids
        .lines()
        .filter_map(|l| l.trim().split_once(' '))
        .collect();
    Ok(tasks
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .map(|t| {
            let (id, now, error) = (text(&t["ID"]), text(&t["CurrentState"]), text(&t["Error"]));
            let status = match error {
                "" => now.to_string(),
                error => format!("{now} ({error})"),
            };
            json!({
                "containerId": ids.get(id).map_or("", |c| c.get(..12).unwrap_or(c)),
                "name": format!("{}.{id}", text(&t["Name"])), "node": t["Node"], "status": status,
                "state": now.split(' ').next().unwrap_or("").to_lowercase(),
            })
        })
        .collect())
}

/// Docker prints sizes such as `2.798GB`, in steps of a thousand.
fn bytes(size: &str) -> f64 {
    let split = size
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(size.len());
    let (number, unit) = size.split_at(split);
    let steps = match unit.trim().to_lowercase().as_str() {
        "kb" => 1,
        "mb" => 2,
        "gb" => 3,
        "tb" => 4,
        _ => 0,
    };
    number.parse::<f64>().unwrap_or(0.0) * 1000f64.powi(steps)
}

/// A folder tree out of the paths below `root`, with the full path as id.
fn tree(paths: &[String], root: &str) -> Value {
    let mut files = Vec::new();
    let mut folders: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for path in paths {
        match path.split_once('/') {
            Some((folder, rest)) => folders.entry(folder).or_default().push(rest.into()),
            None => {
                files.push(json!({"id": format!("{root}/{path}"), "name": path, "type": "file"}))
            }
        }
    }
    let folders = folders.into_iter().map(|(name, inside)| {
        let id = format!("{root}/{name}");
        json!({"id": id, "name": name, "type": "directory", "children": tree(&inside, &id)})
    });
    folders.chain(files).collect()
}

fn graphics(gpu: &Value) -> Value {
    let cards = names(&gpu["cards"]);
    let mut first = cards
        .first()
        .map(|c| c.split(',').map(str::trim))
        .into_iter()
        .flatten();
    let (model, memory, driver) = (first.next(), first.next(), first.next());
    let cuda = Some(text(&gpu["cudaVersion"])).filter(|c| !c.is_empty());
    let shared = gpu["sharedWithServices"].as_i64().unwrap_or(0);
    json!({
        "driverInstalled": driver.is_some(), "driverVersion": driver, "gpuModel": model, "memoryInfo": memory,
        "availableGPUs": cards.len(), "runtimeInstalled": gpu["toolkitInstalled"], "runtimeConfigured": gpu["runtimeConfigured"],
        "swarmEnabled": shared > 0, "gpuResources": shared, "cudaVersion": cuda, "cudaSupport": cuda.is_some(),
    })
}

async fn health(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let name = "docker.getServerHealth";
    let mut all = public(app, actor, name, i, &["serverId", "sinceHours"]).await?;
    let hours = i.number("sinceHours", 24)?.clamp(1, 168);
    let now = Utc::now();
    let (memory, cpus, applications, compose): (i64, i64, i64, i64) = sqlx::query_as(
        r#"with place as (select e."environmentId" from environment e join project p on p."projectId" = e."projectId" where p."organizationId" = $1),
             apps as (select a."memoryReservation" as memory, a."cpuReservation" as cpu from application a
               where a."environmentId" in (select * from place) and coalesce(a."serverId", 'local') = $2)
           select coalesce(sum(case when memory ~ '^[0-9]{1,15}$' then memory::bigint end), 0)::bigint,
             coalesce(sum(case when cpu ~ '^[0-9]{1,15}$' then cpu::bigint end), 0)::bigint, count(*),
             (select count(*) from compose c where c."environmentId" in (select * from place) and coalesce(c."serverId", 'local') = $2)
           from apps"#,
    )
    .bind(&actor.org_id)
    .bind(i.server())
    .fetch_one(&app.pool)
    .await?;
    all["reservation"] = json!({
        "memoryReservedBytes": memory, "cpuReservedNanoCpus": cpus,
        "appCount": applications, "unsupportedComposeCount": compose,
    });
    all["checkedAt"] = now
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        .into();
    all["daemonLogsWindow"] =
        json!({"fromEpoch": now.timestamp() - hours * 3600, "toEpoch": now.timestamp()});
    Ok(all)
}

fn within(range: &Value, at: DateTime<Utc>) -> bool {
    let limit = |key: &str| text(&range[key]).parse::<DateTime<Utc>>().ok();
    limit("start").is_none_or(|s| at >= s) && limit("end").is_none_or(|e| at <= e)
}

fn has_status(wanted: &[String], status: u64) -> bool {
    let class = match status / 100 {
        1 => "info",
        2 => "success",
        3 => "redirect",
        4 => "client",
        _ => "server",
    };
    wanted.is_empty() || wanted.iter().any(|w| w == class)
}

async fn request_log(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Value> {
    api::allow(actor, name, "", i)?;
    let (_, target) = servers::open(app, actor, &i.server()).await?;
    let mut entries = requests::entries(&target).await?;
    let range = i.object("dateRange");
    entries.retain(|(at, _)| within(&range, *at));
    if name == "settings.readStats" {
        let mut hours: BTreeMap<String, u32> = BTreeMap::new();
        for (at, _) in &entries {
            *hours
                .entry(at.format("%Y-%m-%dT%H:00:00Z").to_string())
                .or_default() += 1;
        }
        return Ok(hours
            .into_iter()
            .map(|(hour, count)| json!({"hour": hour, "count": count}))
            .collect());
    }
    let (search, status) = (i.text("search").to_lowercase(), i.list("status")?);
    entries.retain(|(_, e)| {
        text(&e["RequestHost"]).to_lowercase().contains(&search)
            && has_status(&status, e["DownstreamStatus"].as_u64().unwrap_or(0))
    });
    let sort = i.object("sort");
    let column = Some(text(&sort["id"]))
        .filter(|c| !c.is_empty())
        .unwrap_or("time");
    match column {
        "time" | "StartUTC" => entries.sort_by_key(|(at, _)| *at),
        column => entries.sort_by(|(_, a), (_, b)| {
            let (a, b) = (&a[column], &b[column]);
            match (a.as_f64(), b.as_f64()) {
                (Some(a), Some(b)) => a.total_cmp(&b),
                _ => text(a).cmp(text(b)),
            }
        }),
    }
    if sort["desc"] != false {
        entries.reverse();
    }
    let page = i.object("page");
    let size = page["pageSize"].as_u64().unwrap_or(100).clamp(1, 1000) as usize;
    let skip = page["pageIndex"].as_u64().unwrap_or(0) as usize * size;
    let total = entries.len();
    let data: Vec<Value> = entries
        .into_iter()
        .skip(skip)
        .take(size)
        .map(|(_, e)| e)
        .collect();
    Ok(json!({"data": data, "totalCount": total}))
}

/// Everyone may know whether this machine takes services. The rest is for admins.
async fn web_server(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let row: Option<Value> =
        sqlx::query_scalar(r#"select to_jsonb(w) from "webServerSettings" w limit 1"#)
            .fetch_optional(&app.pool)
            .await?;
    let row = row.unwrap_or_default();
    if api::allow(actor, "settings.getWebServerSettings", "local", i).is_err() || !actor.local {
        return Ok(super::shape::pick(&row, &["remoteServersOnly"]));
    }
    let keys = [
        "id",
        "serverIp",
        "host",
        "https",
        "certificateType",
        "letsEncryptEmail",
        "enableDockerCleanup",
        "logCleanupCron",
        "remoteServersOnly",
        "buildsConcurrency",
    ];
    let mut all = super::shape::pick(&row, &keys);
    for (key, column) in [("createdAt", "created_at"), ("updatedAt", "updated_at")] {
        all[key] = super::shape::with_zone(key, row[column].clone());
    }
    let owner: String =
        sqlx::query_scalar("select owner_id from organization order by created_at, id limit 1")
            .fetch_one(&app.pool)
            .await?;
    for (key, value) in [
        ("instanceOwnerId", owner.into()),
        ("mcpEnabled", mcp::is_on(app).await?.into()),
        ("enforceSSO", false.into()),
        ("telemetryProviderIds", json!([])),
        ("whitelabelingConfig", Value::Null),
        ("s3EnvAuthOrganizationId", Value::Null),
        ("vectorAgentOrganizationId", Value::Null),
        ("pendingOwnerId", Value::Null),
        ("pendingOwnerExpiresAt", Value::Null),
    ] {
        all[key] = value;
    }
    Ok(all)
}

/// Adopts networks that Docker has and the organization does not list.
pub async fn import_networks(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let (mut imported, mut errors) = (Vec::new(), Vec::new());
    for name in i.list("names")? {
        let mut input = Map::new();
        input.insert("serverId".into(), i.object("serverId"));
        input.insert("names".into(), json!([name]));
        match api::call(
            app.clone(),
            actor.clone(),
            "network.import",
            Input::new(input),
            None,
        )
        .await
        {
            Ok(_) => imported.push(name),
            Err(e @ (AppError::Forbidden(_) | AppError::LoginRequired | AppError::NotFound)) => {
                return Err(e);
            }
            Err(e) => errors.push(json!({"name": name, "error": crate::jobs::describe(e)})),
        }
    }
    Ok(json!({"imported": imported, "errors": errors}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_become_numbers() {
        assert_eq!(bytes("2.5GB"), 2.5e9);
        assert_eq!(bytes("0B"), 0.0);
        assert_eq!(bytes("12kB"), 12_000.0);
        assert_eq!(bytes(""), 0.0);
    }

    #[test]
    fn paths_become_a_tree() {
        let paths = ["dynamic/a.yml", "dynamic/more/b.yml", "traefik.yml"].map(String::from);
        assert_eq!(
            tree(&paths, "/x"),
            json!([
                {"id": "/x/dynamic", "name": "dynamic", "type": "directory", "children": [
                    {"id": "/x/dynamic/more", "name": "more", "type": "directory", "children": [
                        {"id": "/x/dynamic/more/b.yml", "name": "b.yml", "type": "file"}]},
                    {"id": "/x/dynamic/a.yml", "name": "a.yml", "type": "file"}]},
                {"id": "/x/traefik.yml", "name": "traefik.yml", "type": "file"}])
        );
    }

    #[test]
    fn graphics_cards_are_described() {
        let none = graphics(&json!({"cards": [], "cudaVersion": "", "sharedWithServices": 0}));
        assert_eq!(
            (&none["availableGPUs"], &none["driverInstalled"]),
            (&json!(0), &json!(false))
        );
        let one = graphics(
            &json!({"cards": ["Tesla T4, 15360 MiB, 535.1"], "cudaVersion": "12.2", "sharedWithServices": 1}),
        );
        assert_eq!(
            (&one["gpuModel"], &one["driverVersion"]),
            (&json!("Tesla T4"), &json!("535.1"))
        );
        assert_eq!(one["swarmEnabled"], true);
    }

    #[test]
    fn requests_are_chosen_by_time_and_answer() {
        let at = |t: &str| t.parse::<DateTime<Utc>>().unwrap();
        let range = json!({"start": "2026-01-02T00:00:00Z", "end": "2026-01-03T00:00:00Z"});
        assert!(within(&range, at("2026-01-02T10:00:00Z")));
        assert!(!within(&range, at("2026-01-03T10:00:00Z")));
        assert!(within(&Value::Null, at("2026-01-03T10:00:00Z")));
        assert!(has_status(&[], 404));
        assert!(has_status(&["client".into()], 404));
        assert!(!has_status(&["success".into()], 404));
    }
}
