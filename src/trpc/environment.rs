//! What the project canvas shows about the services of an environment besides their names: which of
//! them refer to each other, what they use, and how large their volumes are.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;

use super::shape::{self, SERVICES, find, many, one};
use crate::access::Actor;
use crate::error::{AppError, AppResult};
use crate::monitor::history;
use crate::{App, envs, servers};

/// Never the content of a file: it can hold secrets.
const MOUNT: [&str; 5] = ["type", "volumeName", "hostPath", "filePath", "mountPath"];
const SOURCE: [&str; 6] = [
    "sourceType",
    "repository",
    "gitlabRepository",
    "bitbucketRepository",
    "giteaRepository",
    "azureDevopsRepository",
];

/// Every minute there is a new measurement, so an older one means that they stopped.
const STALE_MS: i64 = 5 * 60 * 1000;
const SIZES_LAST: Duration = Duration::from_secs(10 * 60);
/// A server that did not answer may do so in a moment.
const FAILURE_LASTS: Duration = Duration::from_secs(60);

type Sizes = Arc<HashMap<String, f64>>;
type Measured = Arc<tokio::sync::Mutex<Option<(Instant, Sizes)>>>;
static SIZES: LazyLock<Mutex<HashMap<String, Measured>>> = LazyLock::new(Mutex::default);

static SHARED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\$\{\{(project|environment)\.([^{}]*)\}\}").unwrap());

struct Service {
    id: String,
    /// Containers of a stack are reached as `<name>-<service>`.
    is_stack: bool,
    name: String,
    hosts: Vec<String>,
    /// Everything that may name another service.
    config: String,
    server: String,
    volumes: HashSet<String>,
}

/// Adds the volumes, the last deployment and the source to the services of `environment.one`.
pub async fn add_details(app: &App, environment: &mut Value) -> AppResult<()> {
    for (list, t, _) in &SERVICES {
        let Some(rows) = environment[*list].as_array_mut() else {
            continue;
        };
        many(app, rows, "mounts", t.id, &shape::MOUNT, t.id).await?;
        for mount in rows
            .iter_mut()
            .filter_map(|r| r["mounts"].as_array_mut())
            .flatten()
        {
            *mount = shape::pick(mount, &MOUNT);
        }
        if !matches!(t.name, "application" | "compose") {
            continue;
        }
        let mut columns = SOURCE.to_vec();
        if t.name == "application" {
            columns.push("dockerImage");
        }
        let fields: String = columns
            .iter()
            .map(|c| format!("'{c}', s.\"{c}\", "))
            .collect();
        let found: Vec<(String, Value)> = sqlx::query_as(AssertSqlSafe(format!(
            r#"select s."{id}", jsonb_build_object({fields} 'deployments', coalesce((
                 select jsonb_agg(d) from (select "startedAt", status from deployment
                   where "{id}" = s."{id}" order by "createdAt" desc limit 1) d), '[]'))
               from "{table}" s where s."{id}" = any($1)"#,
            id = t.id,
            table = t.name,
        )))
        .bind(shape::ids(rows, t.id))
        .fetch_all(&app.pool)
        .await?;
        let mut found: HashMap<String, Value> = found.into_iter().collect();
        for row in rows {
            let more = row[t.id].as_str().and_then(|id| found.remove(id));
            if let (Some(row), Some(Value::Object(more))) = (row.as_object_mut(), more) {
                row.extend(more);
            }
        }
    }
    Ok(())
}

/// The environment with its project, and those of its services that this person sees.
async fn load(app: &App, actor: &Actor, id: &str) -> AppResult<(Value, Vec<Service>)> {
    let id = [id.to_string()];
    let mut rows = find(app, &shape::ENVIRONMENT, "environmentId", &id).await?;
    one(app, &mut rows, "project", "projectId", &shape::PROJECT).await?;
    let allowed = |list: Option<&Vec<String>>| list.is_none_or(|l| l.contains(&id[0]));
    rows.retain(|e| e["project"]["organizationId"] == actor.org_id.as_str());
    if !allowed(actor.environments()) {
        return Err(AppError::NotFound);
    }
    let environment = shape::only(rows)?;
    let mut services = Vec::new();
    for (_, t, _) in &SERVICES {
        let mut rows = find(app, t, "environmentId", &id).await?;
        rows.retain(|r| r[t.id].as_str().is_some_and(|id| actor.sees_service(id)));
        many(app, &mut rows, "mounts", t.id, &shape::MOUNT, t.id).await?;
        // The variables of a database are for itself.
        let config: &[&str] = match t.name {
            "application" => &["env", "buildArgs", "buildSecrets"],
            "compose" => &["env", "composeFile"],
            _ => &[],
        };
        if !config.is_empty() {
            many(app, &mut rows, "domains", t.id, &shape::DOMAIN, t.id).await?;
        }
        services.extend(rows.iter().map(|r| {
            let text = |key: &str| r[key].as_str().unwrap_or("").to_string();
            let nested = |list: &'static str| r[list].as_array().into_iter().flatten();
            Service {
                id: text(t.id),
                is_stack: t.name == "compose",
                name: text("appName"),
                hosts: nested("domains")
                    .filter_map(|d| d["host"].as_str().map(str::to_string))
                    .collect(),
                config: config
                    .iter()
                    .map(|c| text(c))
                    .collect::<Vec<_>>()
                    .join("\n"),
                server: r["serverId"].as_str().unwrap_or("local").to_string(),
                volumes: nested("mounts")
                    .filter(|m| m["type"] == "volume")
                    .filter_map(|m| m["volumeName"].as_str().map(str::to_string))
                    .filter(|name| !name.is_empty())
                    .collect(),
            }
        }));
    }
    Ok((environment, services))
}

/// Whether `text` holds `name` as a word of its own. `ends` looks at what comes after it.
fn mentions(text: &str, name: &str, ends: fn(&str) -> bool) -> bool {
    let name = name.to_ascii_lowercase();
    let is_part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-');
    !name.is_empty()
        && text
            .match_indices(&name)
            .any(|(at, _)| !text[..at].ends_with(is_part) && ends(&text[at + name.len()..]))
}

fn name_ends(rest: &str) -> bool {
    !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

fn stack_ends(rest: &str) -> bool {
    !rest.starts_with(|c: char| c.is_ascii_alphanumeric())
}

/// `shop.example.com.au` is another host than `shop.example.com`, but a sentence can end with it.
fn host_ends(rest: &str) -> bool {
    let longer = rest
        .strip_prefix('.')
        .is_some_and(|r| r.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
    name_ends(rest) && !longer
}

fn links(services: &[Service], project: &str, environment: &str) -> Vec<Value> {
    let (project, environment) = (envs::parse(project), envs::parse(environment));
    let mut found = Vec::new();
    for source in services {
        let mut text = source.config.clone();
        for c in SHARED.captures_iter(&source.config) {
            let vars = if &c[1] == "project" {
                &project
            } else {
                &environment
            };
            if let Some((_, value)) = vars.iter().find(|(key, _)| *key == c[2]) {
                text.push('\n');
                text.push_str(value);
            }
        }
        let text = text.to_ascii_lowercase();
        let ends = |s: &Service| if s.is_stack { stack_ends } else { name_ends };
        found.extend(
            services
                .iter()
                .filter(|s| s.id != source.id)
                .filter(|s| {
                    mentions(&text, &s.name, ends(s))
                        || s.hosts.iter().any(|h| mentions(&text, h, host_ends))
                })
                .map(|s| json!({"source": source.id, "target": s.id})),
        );
    }
    found
}

/// Only IDs leave this function, because the variables hold secrets.
pub async fn connections(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let (environment, services) = load(app, actor, id).await?;
    let env = |of: &Value| of["env"].as_str().unwrap_or("").to_string();
    let (project, own) = (env(&environment["project"]), env(&environment));
    Ok(links(&services, &project, &own).into())
}

/// What each service used in the last measurement. Services without a recent one are left out.
pub async fn usage(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let (_, services) = load(app, actor, id).await?;
    let mut reports: HashMap<&str, Value> = HashMap::new();
    let mut found = Vec::new();
    for s in &services {
        if !reports.contains_key(s.server.as_str()) {
            let latest = history::latest_containers(app, &s.server).await?;
            reports.insert(&s.server, latest);
        }
        let report = &reports[s.server.as_str()];
        let at = report["timestamp"].as_i64().unwrap_or(0);
        if Utc::now().timestamp_millis() - at > STALE_MS {
            continue;
        }
        if let Some((cpu, memory)) = history::used_by(&report["containers"], &s.name) {
            found.push(json!({"id": s.id, "cpu": cpu, "memUsed": memory}));
        }
    }
    Ok(found.into())
}

/// Docker prints sizes like `48.12MB`, and `N/A` when it cannot tell.
fn bytes(size: &str) -> Option<f64> {
    let unit = size.find(|c: char| !c.is_ascii_digit() && c != '.')?;
    let factor = match size[unit..].trim().to_ascii_lowercase().as_str() {
        "b" => 1.0,
        "kb" => 1e3,
        "mb" => 1e6,
        "gb" => 1e9,
        "tb" => 1e12,
        _ => return None,
    };
    Some(size[..unit].parse::<f64>().ok()? * factor)
}

async fn measure(app: &App, actor: &Actor, server: &str) -> AppResult<HashMap<String, f64>> {
    let (_, target) = servers::reach(app, actor, server).await?;
    let script = "docker system df -v --format '{{json .Volumes}}'";
    let text = target.root(script).await?.ok()?;
    let volumes: Value = serde_json::from_str(text.trim()).unwrap_or_default();
    Ok(volumes
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| Some((v["Name"].as_str()?.to_string(), bytes(v["Size"].as_str()?)?)))
        .collect())
}

/// Docker measures every volume of the server each time, which takes long on a full disk. So the
/// sizes are kept for a while, and requests that come meanwhile wait for the same answer.
async fn sizes(app: &App, actor: &Actor, server: &str) -> Sizes {
    let measured = SIZES
        .lock()
        .unwrap()
        .entry(server.to_string())
        .or_default()
        .clone();
    let mut measured = measured.lock().await;
    if let Some((until, sizes)) = measured.as_ref()
        && *until > Instant::now()
    {
        return sizes.clone();
    }
    let sizes = Arc::new(measure(app, actor, server).await.unwrap_or_default());
    let lasts = if sizes.is_empty() {
        FAILURE_LASTS
    } else {
        SIZES_LAST
    };
    *measured = Some((Instant::now() + lasts, sizes.clone()));
    sizes
}

/// The size in bytes of the volumes of each service that has some.
pub async fn volume_sizes(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let (_, services) = load(app, actor, id).await?;
    let mut found = Vec::new();
    for s in services.iter().filter(|s| !s.volumes.is_empty()) {
        let sizes = sizes(app, actor, &s.server).await;
        let known: Vec<f64> = s
            .volumes
            .iter()
            .filter_map(|v| sizes.get(v).copied())
            .collect();
        if !known.is_empty() {
            found.push(json!({"id": s.id, "size": known.iter().sum::<f64>()}));
        }
    }
    Ok(found.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn service(id: &str, name: &str, config: &str) -> Service {
        Service {
            id: id.into(),
            is_stack: false,
            name: name.into(),
            hosts: Vec::new(),
            config: config.into(),
            server: "local".into(),
            volumes: HashSet::new(),
        }
    }

    fn pairs(services: &[Service], project: &str, environment: &str) -> Vec<(String, String)> {
        let text = |v: &Value| v.as_str().unwrap().to_string();
        links(services, project, environment)
            .iter()
            .map(|l| (text(&l["source"]), text(&l["target"])))
            .collect()
    }

    #[test]
    fn a_name_in_a_variable_connects_two_services() {
        let services = [
            service("web", "shop-web-a1", "DB=postgres://u:p@Shop-DB-b2:5432/x"),
            service("db", "shop-db-b2", ""),
            service("other", "shop-db", ""),
        ];
        assert_eq!(pairs(&services, "", ""), [("web".into(), "db".into())]);
    }

    #[test]
    fn shared_variables_count_where_they_are_used() {
        let services = [
            service(
                "web",
                "web-1",
                "DB=${{project.DB}}\nCACHE=${{environment.CACHE}}",
            ),
            service("db", "db-1", ""),
            service("cache", "cache-1", ""),
            service("unused", "unused-1", ""),
        ];
        let found = pairs(&services, "DB=db-1:5432\nX=unused-1", "CACHE=cache-1:6379");
        assert_eq!(
            found,
            [("web".into(), "db".into()), ("web".into(), "cache".into())]
        );
    }

    #[test]
    fn containers_of_a_stack_and_domains_count_too() {
        let mut stack = service("stack", "stack-1", "");
        stack.is_stack = true;
        let mut api = service("api", "api-1", "");
        api.hosts = vec!["shop.example.com".into()];
        let web = |config: &str| service("web", "web-1", config);
        let targets = |config: &str, other: Service| pairs(&[web(config), other], "", "").len();
        assert_eq!(targets("A=http://stack-1-minio:9000", stack), 1);
        assert_eq!(targets("A=https://shop.example.com/x", api), 1);
        let mut api = service("api", "api-1", "");
        api.hosts = vec!["shop.example.com".into()];
        assert_eq!(targets("A=https://shop.example.com.au", api), 0);
    }

    #[test]
    fn sizes_of_docker_become_bytes() {
        assert_eq!(bytes("48.12MB"), Some(48.12e6));
        assert_eq!(bytes("0B"), Some(0.0));
        assert_eq!(bytes("N/A"), None);
    }
}
