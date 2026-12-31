//! Operations of administrators: handing resources to a member, limits of this server and
//! certificates that hide others.

use std::collections::HashSet;

use rustls::pki_types::CertificateDer;
use rustls::pki_types::pem::PemObject;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, Row};
use x509_parser::prelude::*;

use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::exec::Target;
use crate::traefik::{DYNAMIC, ascii_host};
use crate::{App, servers};

const KINDS: [&str; 8] = [
    "application",
    "compose",
    "postgres",
    "mysql",
    "mariadb",
    "mongo",
    "redis",
    "libsql",
];

/// `None` for every name that this module does not answer.
pub async fn call(
    app: &App,
    actor: &Actor,
    name: &str,
    input: &Map<String, Value>,
    writes: bool,
) -> AppResult<Option<Value>> {
    if !matches!(
        (name, writes),
        ("project.reassign", true)
            | ("admin.getAgentSettings", false)
            | ("admin.setupMonitoring", true)
            | ("settings.certificateConflicts", false)
            | ("settings.fixCertificateConflicts", true)
    ) {
        return Ok(None);
    }
    if !actor.is_admin() {
        return Err(AppError::Forbidden("Only administrators can do this."));
    }
    Ok(Some(match name {
        "project.reassign" => reassign(app, actor, input).await?,
        "admin.getAgentSettings" => {
            local(app, actor).await?;
            crate::monitor::limits(app, "local").await?
        }
        "admin.setupMonitoring" => setup_monitoring(app, actor, input).await?,
        "settings.certificateConflicts" => {
            let server = server_of(input);
            if server == "local" && !actor.local {
                json!([])
            } else {
                let (_, target) = servers::reach(app, actor, &server).await?;
                json!(servers::looking(shadowed(app, actor, &server, &target)).await?)
            }
        }
        _ => fix(app, actor, input).await?,
    }))
}

async fn local(app: &App, actor: &Actor) -> AppResult<()> {
    servers::reach(app, actor, "local").await.map(|_| ())
}

fn server_of(input: &Map<String, Value>) -> String {
    match input.get("serverId").and_then(Value::as_str) {
        Some(id) if !id.is_empty() => id.into(),
        _ => "local".into(),
    }
}

fn strings(value: Option<&Value>) -> Option<Vec<String>> {
    let list = value?.as_array()?;
    list.iter()
        .map(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_string))
        .collect()
}

async fn setup_monitoring(
    app: &App,
    actor: &Actor,
    input: &Map<String, Value>,
) -> AppResult<Value> {
    if input.get("agentConfig").is_some_and(|c| !c.is_null()) {
        return bad(
            "OpenDeploy measures without an agent, so it only takes CPU, memory and disk limits.",
        );
    }
    local(app, actor).await?;
    let mut limits = crate::monitor::limits(app, "local").await?;
    for name in ["cpu", "memory", "disk"] {
        if let Some(value) = input.get(name).filter(|v| !v.is_null()) {
            limits[name] = value.clone();
        }
    }
    limits["serverId"] = "local".into();
    let limits = limits.as_object().cloned().unwrap_or_default();
    api::call(
        app.clone(),
        actor.clone(),
        "server.setupMonitoring",
        Input::new(limits),
        None,
    )
    .await?;
    Ok(true.into())
}

async fn reassign(app: &App, actor: &Actor, input: &Map<String, Value>) -> AppResult<Value> {
    let user = input.get("userId").and_then(Value::as_str).unwrap_or("");
    let invalid = || AppError::BadRequest("Choose the member and what to hand over.".into());
    let projects = strings(input.get("projectIds")).ok_or_else(invalid)?;
    let environments = strings(input.get("environmentIds")).ok_or_else(invalid)?;
    let mut picked: Vec<(&str, Vec<String>)> = KINDS.iter().map(|k| (*k, Vec::new())).collect();
    for service in input
        .get("services")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?
    {
        let kind = service["type"].as_str().unwrap_or("");
        let id = service["id"].as_str().ok_or_else(invalid)?;
        let list = picked
            .iter_mut()
            .find(|(k, _)| *k == kind)
            .ok_or_else(invalid)?;
        list.1.push(id.into());
    }

    let mut tx = app.pool.begin().await?;
    let (member, role): (String, String) = sqlx::query_as(
        "select id, role from member where user_id = $1 and organization_id = $2 for update",
    )
    .bind(user)
    .bind(&actor.org_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::BadRequest("The selected user is not a member of this organization.".into())
    })?;
    let foreign =
        || AppError::BadRequest("Some of the selected items are not in this organization.".into());
    let known = |sql: &str| AssertSqlSafe(sql.to_string());
    let found: bool = sqlx::query_scalar(known(
        r#"select not exists(select 1 from unnest($2::text[]) x where not exists(
               select 1 from project where "projectId" = x and "organizationId" = $1))
           and not exists(select 1 from unnest($3::text[]) x where not exists(
               select 1 from environment e join project p on p."projectId" = e."projectId"
               where e."environmentId" = x and p."organizationId" = $1))"#,
    ))
    .bind(&actor.org_id)
    .bind(&projects)
    .bind(&environments)
    .fetch_one(&mut *tx)
    .await?;
    if !found {
        return Err(foreign());
    }

    // Inside a chosen project everything moves that belongs to whoever has the project now, so
    // the projects themselves change last.
    let (mut in_projects, mut in_environments, mut services) =
        (projects.clone(), Vec::new(), Vec::new());
    let rows = sqlx::query(
        r#"update environment e set "assignedTo" = $1 from project p
           where p."projectId" = e."projectId" and p."organizationId" = $2
             and case when p."projectId" = any($3) then e."assignedTo" is not distinct from p."assignedTo"
                      else e."environmentId" = any($4) end
           returning e."environmentId", p."projectId""#,
    )
    .bind(user)
    .bind(&actor.org_id)
    .bind(&projects)
    .bind(&environments)
    .fetch_all(&mut *tx)
    .await?;
    for row in rows {
        in_environments.push(row.get::<String, _>(0));
        in_projects.push(row.get::<String, _>(1));
    }
    for (kind, ids) in &picked {
        let mine: i64 = sqlx::query_scalar(AssertSqlSafe(format!(
            r#"select count(*) from {kind} s join environment e on e."environmentId" = s."environmentId"
               join project p on p."projectId" = e."projectId"
               where p."organizationId" = $1 and s."{kind}Id" = any($2)"#
        )))
        .bind(&actor.org_id)
        .bind(ids)
        .fetch_one(&mut *tx)
        .await?;
        if mine != ids.iter().collect::<HashSet<_>>().len() as i64 {
            return Err(foreign());
        }
        let rows = sqlx::query(AssertSqlSafe(format!(
            r#"update {kind} s set "assignedTo" = $1 from environment e, project p
               where e."environmentId" = s."environmentId" and p."projectId" = e."projectId"
                 and p."organizationId" = $2
                 and case when p."projectId" = any($3) then s."assignedTo" is not distinct from p."assignedTo"
                          else s."{kind}Id" = any($4) end
               returning s."{kind}Id", e."environmentId", p."projectId""#
        )))
        .bind(user)
        .bind(&actor.org_id)
        .bind(&projects)
        .bind(ids)
        .fetch_all(&mut *tx)
        .await?;
        for row in rows {
            services.push(row.get::<String, _>(0));
            in_environments.push(row.get::<String, _>(1));
            in_projects.push(row.get::<String, _>(2));
        }
    }
    let moved: i64 = sqlx::query_scalar(
        r#"with u as (update project set "assignedTo" = $1 where "projectId" = any($2) returning 1)
           select count(*) from u"#,
    )
    .bind(user)
    .bind(&projects)
    .fetch_one(&mut *tx)
    .await?;
    let environments_moved = {
        let unique: HashSet<&String> = in_environments.iter().collect();
        let direct: i64 = sqlx::query_scalar(
            r#"select count(*) from environment where "environmentId" = any($1) and "assignedTo" = $2"#,
        )
        .bind(unique.into_iter().cloned().collect::<Vec<_>>())
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
        direct
    };
    if role != "owner" && role != "admin" {
        sqlx::query(
            r#"update member set
                 "accesedProjects" = array(select distinct unnest("accesedProjects" || $2::text[])),
                 "accessedEnvironments" = array(select distinct unnest("accessedEnvironments" || $3::text[])),
                 "accesedServices" = array(select distinct unnest("accesedServices" || $4::text[]))
               where id = $1"#,
        )
        .bind(&member)
        .bind(&in_projects)
        .bind(&in_environments)
        .bind(&services)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(json!({"projects": moved, "environments": environments_moved, "services": services.len()}))
}

struct Served {
    host: String,
    https: bool,
    kind: String,
    resolver: String,
    organization: Option<String>,
}

impl Served {
    fn lets_encrypt(&self) -> bool {
        self.kind == "letsencrypt" || (self.kind == "custom" && self.resolver == "letsencrypt")
    }

    fn other_resolver(&self) -> bool {
        self.kind == "custom" && !self.resolver.is_empty() && self.resolver != "letsencrypt"
    }
}

fn normalize(host: &str) -> String {
    let host = host.trim();
    ascii_host(host)
        .unwrap_or_else(|| host.into())
        .to_lowercase()
}

fn wildcard_matches(name: &str, host: &str) -> bool {
    let (name, host) = (name.to_lowercase(), host.to_lowercase());
    match name.strip_prefix("*.") {
        Some(rest) => host
            .split_once('.')
            .is_some_and(|(label, tail)| !label.is_empty() && tail == rest),
        None => name == host,
    }
}

fn covers(chain: &str, key: &str, host: &str) -> bool {
    if !crate::certs::matches(chain, key) {
        return false;
    }
    let Some(Ok(first)) = CertificateDer::pem_slice_iter(chain.as_bytes()).next() else {
        return false;
    };
    let Ok((_, cert)) = X509Certificate::from_der(&first) else {
        return false;
    };
    let Ok(Some(alt)) = cert.subject_alternative_name() else {
        return false;
    };
    cert.validity().is_valid()
        && alt
            .value
            .general_names
            .iter()
            .any(|name| matches!(name, GeneralName::DNSName(n) if wildcard_matches(n, host)))
}

/// The names of each certificate that Let's Encrypt gave.
fn issued(acme: &str) -> Vec<Vec<String>> {
    let store: Value = serde_json::from_str(acme).unwrap_or(Value::Null);
    let list = store["letsencrypt"]["Certificates"].as_array();
    list.into_iter()
        .flatten()
        .map(|c| {
            let domain = &c["domain"];
            let sans = domain["sans"].as_array().into_iter().flatten();
            std::iter::once(&domain["main"])
                .chain(sans)
                .filter_map(|n| n.as_str().map(str::to_lowercase))
                .collect()
        })
        .collect()
}

/// A certificate can only go as a whole, so a name stays when it shares one that must stay.
fn removable(mut hosts: HashSet<String>, issued: &[Vec<String>]) -> Vec<String> {
    let mut changed = true;
    while changed {
        changed = false;
        for names in issued {
            if names.iter().any(|n| hosts.contains(n)) && !names.iter().all(|n| hosts.contains(n)) {
                for name in names {
                    changed = hosts.remove(name) || changed;
                }
            }
        }
    }
    let mut hosts: Vec<String> = hosts.into_iter().collect();
    hosts.sort();
    hosts
}

fn without(acme: &str, hosts: &[String]) -> Option<String> {
    let mut store: Value = serde_json::from_str(acme).ok()?;
    let names = issued(acme);
    let list = store["letsencrypt"]["Certificates"].as_array_mut()?;
    let before = list.len();
    let mut names = names.iter();
    list.retain(|_| {
        names
            .next()
            .is_none_or(|n| !n.iter().all(|n| hosts.contains(n)))
    });
    if list.len() == before {
        return None;
    }
    serde_json::to_string_pretty(&store).ok()
}

fn shadowed_hosts(
    served: &[Served],
    uploaded: &[(String, String)],
    issued: &[Vec<String>],
    organization: &str,
) -> Vec<String> {
    let stored: HashSet<&String> = issued.iter().flatten().collect();
    let still: HashSet<String> = served
        .iter()
        .filter(|s| s.lets_encrypt())
        .map(|s| normalize(&s.host))
        .collect();
    let hosts = served
        .iter()
        .filter(|s| s.https && !s.lets_encrypt())
        .filter(|s| s.organization.as_deref().is_none_or(|o| o == organization))
        .filter_map(|s| {
            let host = normalize(&s.host);
            let hidden = stored.contains(&host)
                && !still.contains(&host)
                && (s.other_resolver() || uploaded.iter().any(|(c, k)| covers(c, k, &host)));
            hidden.then_some(host)
        })
        .collect();
    removable(hosts, issued)
}

async fn read_acme(target: &Target) -> AppResult<String> {
    target
        .root(&format!("cat {DYNAMIC}/acme.json 2>/dev/null || true"))
        .await?
        .ok()
}

async fn shadowed(
    app: &App,
    actor: &Actor,
    server: &str,
    target: &Target,
) -> AppResult<Vec<String>> {
    let id = Some(server).filter(|s| *s != "local");
    let rows = sqlx::query(
        r#"select d.host, d.https, d."certificateType"::text, coalesce(d."customCertResolver", ''), p."organizationId"
           from domain d
           left join preview_deployments pd on pd."previewDeploymentId" = d."previewDeploymentId"
           left join application a on a."applicationId" = coalesce(d."applicationId", pd."applicationId")
           left join compose c on c."composeId" = d."composeId"
           join environment e on e."environmentId" = coalesce(a."environmentId", c."environmentId")
           join project p on p."projectId" = e."projectId"
           where d.enabled and coalesce(a."serverId", c."serverId") is not distinct from $1"#,
    )
    .bind(id)
    .fetch_all(&app.pool)
    .await?;
    let mut served: Vec<Served> = rows
        .iter()
        .map(|r| Served {
            host: r.get(0),
            https: r.get(1),
            kind: r.get(2),
            resolver: r.get(3),
            organization: r.get(4),
        })
        .collect();
    if id.is_none() {
        let panel = sqlx::query(
            r#"select host, coalesce(https, false), "certificateType"::text from "webServerSettings"
               where coalesce(host, '') <> '' limit 1"#,
        )
        .fetch_optional(&app.pool)
        .await?;
        served.extend(panel.map(|r| Served {
            host: r.get(0),
            https: r.get(1),
            kind: r.get(2),
            resolver: String::new(),
            organization: None,
        }));
    }
    if !served.iter().any(|s| s.https && !s.lets_encrypt()) {
        return Ok(Vec::new());
    }
    let uploaded: Vec<(String, String)> = sqlx::query_as(
        r#"select "certificateData", "privateKey" from certificate
           where "serverId" is not distinct from $1"#,
    )
    .bind(id)
    .fetch_all(&app.pool)
    .await?;
    let acme = read_acme(target).await?;
    Ok(shadowed_hosts(
        &served,
        &uploaded,
        &issued(&acme),
        &actor.org_id,
    ))
}

const RESTART: &str = "docker restart dokploy-traefik >/dev/null && sleep 3 && docker inspect --format '{{.State.Running}}' dokploy-traefik | grep -qx true";

/// Traefik writes back what it holds in memory when it stops, so the names are taken out once
/// more after the first restart.
async fn restart_without(target: &Target, hosts: &[String], original: &str) -> AppResult<()> {
    let file = format!("{DYNAMIC}/acme.json");
    let result = async {
        target.root(RESTART).await?.ok()?;
        if let Some(again) = without(&read_acme(target).await?, hosts) {
            crate::traefik::write(target, &file, &again).await?;
            target.root(RESTART).await?.ok()?;
        }
        AppResult::Ok(())
    }
    .await;
    if result.is_err() {
        crate::traefik::write(target, &file, original).await?;
        target.root(RESTART).await?.ok()?;
        return bad("Traefik did not come back up, so acme.json was restored.");
    }
    Ok(())
}

async fn fix(app: &App, actor: &Actor, input: &Map<String, Value>) -> AppResult<Value> {
    // Two fixes at once would restore each other's copies.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let confirmed: HashSet<String> = strings(input.get("hosts"))
        .filter(|h| !h.is_empty())
        .ok_or_else(|| AppError::BadRequest("Choose the host names to fix.".into()))?
        .iter()
        .map(|h| normalize(h))
        .collect();
    let server = server_of(input);
    let one = ONE.lock().await;
    let (_, target) = servers::open(app, actor, &server).await?;
    let found = shadowed(app, actor, &server, &target).await?;
    let original = read_acme(&target).await?;
    let chosen = found
        .into_iter()
        .filter(|h| confirmed.contains(h))
        .collect();
    let hosts = removable(chosen, &issued(&original));
    let Some(updated) = without(&original, &hosts) else {
        return Ok(json!([]));
    };
    let file = format!("{DYNAMIC}/acme.json");
    crate::traefik::write(&target, &format!("{file}.bak"), &original).await?;
    crate::traefik::write(&target, &file, &updated).await?;
    let running = "docker ps -q --filter status=running --filter 'name=^dokploy-traefik$'";
    if target.root(running).await?.ok()?.trim().is_empty() {
        return Ok(json!(hosts));
    }
    if server == "local" {
        // The answer travels through the Traefik that restarts.
        let names = hosts.clone();
        tokio::spawn(async move {
            let _one = one;
            if let Err(error) = restart_without(&target, &names, &original).await {
                tracing::error!("fixing certificate conflicts failed: {error:?}");
            }
        });
    } else {
        restart_without(&target, &hosts, &original).await?;
    }
    Ok(json!(hosts))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACME: &str = r#"{"letsencrypt":{"Account":{},"Certificates":[
        {"domain":{"main":"a.example.com","sans":["b.example.com"]}},
        {"domain":{"main":"c.example.com"}}]}}"#;

    fn served(host: &str, kind: &str, resolver: &str) -> Served {
        Served {
            host: host.into(),
            https: true,
            kind: kind.into(),
            resolver: resolver.into(),
            organization: None,
        }
    }

    #[test]
    fn a_certificate_only_goes_as_a_whole() {
        let names = issued(ACME);
        let only_a = HashSet::from(["a.example.com".to_string(), "c.example.com".to_string()]);
        assert_eq!(removable(only_a, &names), ["c.example.com"]);
        let left = without(ACME, &["c.example.com".to_string()]).unwrap();
        assert_eq!(issued(&left), [names[0].clone()]);
        assert!(left.contains("Account"));
        assert!(without(ACME, &["a.example.com".to_string()]).is_none());
    }

    #[test]
    fn another_resolver_hides_the_old_certificate_unless_the_host_still_asks_for_it() {
        let names = issued(ACME);
        let mine = [served("C.example.com", "custom", "cloudflare")];
        assert_eq!(shadowed_hosts(&mine, &[], &names, "o"), ["c.example.com"]);
        let both = [
            served("c.example.com", "custom", "cloudflare"),
            served("c.example.com", "letsencrypt", ""),
        ];
        assert!(shadowed_hosts(&both, &[], &names, "o").is_empty());
        let plain = [served("c.example.com", "none", "")];
        assert!(shadowed_hosts(&plain, &[], &names, "o").is_empty());
    }

    #[test]
    fn a_wildcard_covers_one_label() {
        assert!(wildcard_matches("*.example.com", "A.example.com"));
        assert!(!wildcard_matches("*.example.com", "a.b.example.com"));
        assert!(!wildcard_matches("*.example.com", "example.com"));
    }
}
