//! Dokploy's one-click high availability: at least two replicas of a stateless application, spread
//! over the nodes of the swarm.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::exec::Target;
use crate::registries::Registry;
use crate::swarm::{self, RegistryAuth, Service};
use crate::{App, servers};

const SPREAD_BY_NODE: &str = "node.id";
const WORKERS_ONLY: &str = "node.role==worker";

pub async fn read(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    let (s, target) = open(app, actor, i).await?;
    let nodes = list(&target, "/nodes").await?;
    let placement = &s.row["placementSwarm"];
    if action == "highAvailabilityReplicas" {
        let filters = json!({"service": [s.app_name()?], "desired-state": ["running"]});
        let path = format!("/tasks?filters={}", encode(&filters.to_string()));
        let tasks = list(&target, &path).await.unwrap_or_default();
        let replicas: Vec<(String, String)> = tasks
            .iter()
            .map(|t| {
                let id = t["NodeID"].as_str().unwrap_or("");
                let node = nodes
                    .iter()
                    .find(|n| n["ID"] == id)
                    .and_then(|n| n["Description"]["Hostname"].as_str())
                    .unwrap_or(if id.is_empty() { "unassigned" } else { id });
                let state = t["Status"]["State"].as_str().unwrap_or("unknown");
                (node.to_string(), state.to_string())
            })
            .collect();
        let eligible = eligible(&nodes, &constraints(placement));
        let tasks: Vec<Value> = replicas
            .iter()
            .map(|(node, state)| json!({"node": node, "state": state}))
            .collect();
        return Ok(json!({
            "tasks": tasks,
            "health": health(desired(&s.row), &replicas, eligible),
        }));
    }
    let workers = constraints(placement).iter().any(|c| is_workers_only(c));
    let asked = match i.has("workersOnly") {
        true => i.flag("workersOnly"),
        false => workers,
    };
    let checks = checks(&s, &nodes, asked);
    let replicas = desired(&s.row);
    Ok(json!({
        "enabled": replicas >= 2 && spreads(placement),
        "workersOnly": workers,
        "replicas": replicas,
        "nodes": nodes.len(),
        "canEnable": checks.iter().all(|c| c["ok"] == true),
        "checks": checks,
    }))
}

pub async fn write(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    let (s, target) = open(app, actor, i).await?;
    if action == "rebalanceHighAvailability" {
        api::allow(actor, "application.deploy", &s.id, i)?;
        rebalance(app, &s, &target).await?;
        return Ok(true.into());
    }
    api::allow(actor, "application.update", &s.id, i)?;
    if !actor.may("create_services") {
        return Err(AppError::Forbidden(
            "You may not create services, so you cannot change their replicas.",
        ));
    }
    let columns = if i.flag("enabled") {
        let workers = i.flag("workersOnly");
        let nodes = list(&target, "/nodes").await?;
        if let Some(failed) = checks(&s, &nodes, workers).iter().find(|c| c["ok"] != true) {
            return bad(failed["message"].as_str().unwrap_or("").to_string());
        }
        enabled(&s.row, workers)
    } else {
        disabled(&s.row)
    };
    swarm::update(app, "application", &s.id, &columns).await?;
    Ok(true.into())
}

async fn open(app: &App, actor: &Actor, i: &Input) -> AppResult<(Service, Target)> {
    let id = i.text("applicationId");
    let s = swarm::load(app, actor, "application", &id).await?;
    api::allow(actor, "application.one", &id, i)?;
    let (_, target) = servers::open(app, actor, s.server_id()).await?;
    Ok((s, target))
}

async fn list(target: &Target, path: &str) -> AppResult<Vec<Value>> {
    let (status, reply) = swarm::api(target, "GET", path, None, None).await?;
    match reply {
        Value::Array(list) if status == 200 => Ok(list),
        _ => bad("Docker on this server is not a swarm manager, or did not answer."),
    }
}

fn encode(text: &str) -> String {
    text.bytes().map(|b| format!("%{b:02X}")).collect()
}

async fn rebalance(app: &App, s: &Service, target: &Target) -> AppResult<()> {
    let path = format!("/services/{}", s.app_name()?);
    let (status, current) = swarm::api(target, "GET", &path, None, None).await?;
    if status != 200 {
        return bad("The application is not running. Deploy it first.");
    }
    let registry = s.text("registryId");
    let registry = match registry.is_empty() {
        true => s.text("buildRegistryId"),
        false => registry,
    };
    let auth = if !registry.is_empty() {
        Some(
            Registry::load(app, &s.organization_id, registry)
                .await?
                .auth,
        )
    } else {
        let (username, password) = (s.text("username"), s.text("password"));
        (s.text("sourceType") == "docker" && !username.is_empty() && !password.is_empty()).then(
            || RegistryAuth {
                server: s.text("registryUrl").into(),
                username: username.into(),
                password: password.into(),
            },
        )
    };
    let mut spec = current["Spec"].clone();
    let forced = spec["TaskTemplate"]["ForceUpdate"].as_i64().unwrap_or(0);
    spec["TaskTemplate"]["ForceUpdate"] = (forced + 1).into();
    let path = format!(
        "/services/{}/update?version={}",
        current["ID"].as_str().unwrap_or(""),
        current["Version"]["Index"]
    );
    let (status, reply) = swarm::api(target, "POST", &path, auth.as_ref(), Some(&spec)).await?;
    if status >= 300 {
        return bad(format!(
            "Docker refused to rebalance: {}",
            reply["message"].as_str().unwrap_or("no reason given")
        ));
    }
    Ok(())
}

fn texts(value: &Value) -> Vec<String> {
    let list = value.as_array().map(Vec::as_slice).unwrap_or_default();
    list.iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect()
}

fn constraints(placement: &Value) -> Vec<String> {
    texts(&placement["Constraints"])
}

fn is_workers_only(constraint: &str) -> bool {
    constraint.split_whitespace().collect::<String>() == WORKERS_ONLY
}

fn preferences(placement: &Value) -> Vec<Value> {
    placement["Preferences"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn is_spread(preference: &Value) -> bool {
    preference["Spread"]["SpreadDescriptor"] == SPREAD_BY_NODE
}

fn spreads(placement: &Value) -> bool {
    preferences(placement).iter().any(is_spread)
}

fn desired(row: &Value) -> i64 {
    match &row["modeSwarm"] {
        Value::Null => row["replicas"].as_i64().unwrap_or(1),
        mode => mode["Replicated"]["Replicas"].as_i64().unwrap_or(1),
    }
}

/// A constraint on something the list of nodes does not tell counts as met, so that it never stands
/// in the way.
fn matches(node: &Value, constraint: &str) -> bool {
    let constraint: String = constraint.split_whitespace().collect();
    let split = |operator: &str| constraint.split_once(operator);
    let (key, value, equal) = match (split("=="), split("!=")) {
        (Some((k, v)), _) => (k, v, true),
        (None, Some((k, v))) => (k, v, false),
        _ => return true,
    };
    let actual = match key {
        "node.id" => &node["ID"],
        "node.hostname" => &node["Description"]["Hostname"],
        "node.role" => &node["Spec"]["Role"],
        "node.platform.os" => &node["Description"]["Platform"]["OS"],
        "node.platform.arch" => &node["Description"]["Platform"]["Architecture"],
        _ => match key.strip_prefix("node.labels.") {
            Some(label) => &node["Spec"]["Labels"][label],
            None => return true,
        },
    };
    (actual.as_str().unwrap_or("") == value) == equal
}

fn eligible(nodes: &[Value], constraints: &[String]) -> usize {
    nodes
        .iter()
        .filter(|n| {
            n["Status"]["State"] == "ready"
                && n["Spec"]["Availability"] == "active"
                && constraints.iter().all(|c| matches(n, c))
        })
        .count()
}

fn health(desired: i64, replicas: &[(String, String)], eligible: usize) -> Value {
    let running: Vec<&str> = replicas
        .iter()
        .filter(|(_, state)| state == "running")
        .map(|(node, _)| node.as_str())
        .collect();
    let used = running.iter().collect::<HashSet<_>>().len();
    let can_rebalance = used < running.len().min(eligible);
    let count = running.len();
    let degraded = if (count as i64) < desired {
        Some(format!("{count} of {desired} replicas running."))
    } else if can_rebalance {
        Some(format!(
            "Replicas run on {used} node(s) while {eligible} are available, usually after a node went down and came back. Rebalance to spread them again."
        ))
    } else if count > 1 && used < 2 {
        Some(format!(
            "All replicas run on 1 node because only {eligible} node(s) are available. If that node goes down, the application goes down too."
        ))
    } else {
        None
    };
    json!({"running": count, "degraded": degraded, "canRebalance": can_rebalance})
}

fn checks(s: &Service, nodes: &[Value], workers_only: bool) -> Vec<Value> {
    let row = &s.row;
    let set = |column: &str| !s.text(column).is_empty();
    let image = s.text("sourceType") == "docker" || set("registryId") || set("buildRegistryId");
    let test = texts(&row["healthCheckSwarm"]["Test"]);
    let health_check = test.first().is_some_and(|first| first != "NONE");
    let host_ports = match &row["endpointSpecSwarm"] {
        Value::Null => s.ports.iter().any(|p| p["publishMode"] == "host"),
        endpoint => endpoint["Ports"].as_array().is_some_and(|ports| {
            ports.iter().any(|p| {
                p["PublishMode"]
                    .as_str()
                    .is_none_or(|m| m.is_empty() || m == "host")
            })
        }),
    };
    let replicated = row["modeSwarm"].is_null() || row["modeSwarm"]["Replicated"].is_object();
    let others: Vec<String> = constraints(&row["placementSwarm"])
        .into_iter()
        .filter(|c| !is_workers_only(c))
        .collect();
    let matching = match others.is_empty() {
        true => "",
        false => " that match the placement constraints",
    };
    let mut wanted = others;
    if workers_only {
        wanted.push(WORKERS_ONLY.into());
    }
    let count = eligible(nodes, &wanted);
    let (kind, add) = match workers_only {
        true => ("worker node", "workers"),
        false => ("node", "nodes"),
    };
    let mounts = s.mounts.len();
    let check = |id: &str, ok: bool, yes: String, no: String| json!({"id": id, "ok": ok, "message": if ok { yes } else { no }});
    vec![
        check(
            "stateless",
            mounts == 0,
            "No volumes or file mounts: replicas can run on any node.".into(),
            format!("Has {mounts} mount(s). Mounts are local to a node, so other replicas would start with empty data. Remove them to enable high availability."),
        ),
        check(
            "image",
            image,
            "Every node can pull the image.".into(),
            "The image is built on this server only. Select a registry in Cluster Settings so other nodes can pull it.".into(),
        ),
        check(
            "mode",
            replicated,
            "Replicated mode.".into(),
            "Swarm Settings set a global or job mode. Switch the mode to replicated.".into(),
        ),
        check(
            "nodes",
            count >= 2,
            format!("{count} {kind}s available{matching}."),
            format!("{count} {kind}(s) available{matching}, at least 2 are needed. Add {add} to the swarm or relax the placement constraints."),
        ),
        check(
            "healthcheck",
            health_check,
            "Health check configured.".into(),
            "No health check. Add one in Swarm Settings so Swarm only sends traffic to replicas that are ready and can roll back a broken deploy.".into(),
        ),
        check(
            "hostPorts",
            !host_ports,
            "No host-mode ports.".into(),
            "Has ports in host mode, which allow only one replica per node. Switch them to ingress mode.".into(),
        ),
    ]
}

fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn enabled(row: &Value, workers_only: bool) -> Value {
    let mut placement = object(&row["placementSwarm"]);
    let mut wanted: Vec<String> = constraints(&row["placementSwarm"])
        .into_iter()
        .filter(|c| !is_workers_only(c))
        .collect();
    if workers_only {
        wanted.push(WORKERS_ONLY.into());
    }
    placement.insert("Constraints".into(), wanted.into());
    if !spreads(&row["placementSwarm"]) {
        let mut spread = preferences(&row["placementSwarm"]);
        spread.push(json!({"Spread": {"SpreadDescriptor": SPREAD_BY_NODE}}));
        placement.insert("Preferences".into(), spread.into());
    }
    // With start-first the old task still counts for its node, so new ones pile up on one node.
    let ordered = |column: &str, extra: &[(&str, Value)]| {
        let mut config: HashMap<String, Value> = object(&row[column]).into_iter().collect();
        config.insert("Parallelism".into(), 1.into());
        config.insert("Order".into(), "stop-first".into());
        for (key, value) in extra {
            config.insert((*key).into(), value.clone());
        }
        json!(config)
    };
    json!({
        "replicas": desired(row).max(2),
        "modeSwarm": null,
        "placementSwarm": placement,
        "updateConfigSwarm": ordered("updateConfigSwarm", &[("FailureAction", "rollback".into())]),
        "rollbackConfigSwarm": ordered("rollbackConfigSwarm", &[]),
    })
}

fn disabled(row: &Value) -> Value {
    let mut placement = object(&row["placementSwarm"]);
    let wanted: Vec<String> = constraints(&row["placementSwarm"])
        .into_iter()
        .filter(|c| !is_workers_only(c))
        .collect();
    let kept: Vec<Value> = preferences(&row["placementSwarm"])
        .into_iter()
        .filter(|p| !is_spread(p))
        .collect();
    placement.remove("Constraints");
    placement.remove("Preferences");
    if !wanted.is_empty() {
        placement.insert("Constraints".into(), wanted.into());
    }
    if !kept.is_empty() {
        placement.insert("Preferences".into(), kept.into());
    }
    let start_first = |column: &str| {
        let mut config = row[column].clone();
        if config.is_object() {
            config["Order"] = "start-first".into();
        }
        config
    };
    json!({
        "replicas": 1,
        "modeSwarm": null,
        "placementSwarm": (!placement.is_empty()).then_some(placement),
        "updateConfigSwarm": start_first("updateConfigSwarm"),
        "rollbackConfigSwarm": start_first("rollbackConfigSwarm"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enabling_and_disabling_keep_other_placement_rules() {
        let row =
            json!({"replicas": 1, "placementSwarm": {"Constraints": ["node.labels.zone==a"]}});
        let on = enabled(&row, true);
        assert_eq!(on["replicas"], 2);
        assert_eq!(
            on["placementSwarm"]["Constraints"],
            json!(["node.labels.zone==a", WORKERS_ONLY])
        );
        assert!(spreads(&on["placementSwarm"]));
        assert_eq!(on["updateConfigSwarm"]["Order"], "stop-first");
        let off = disabled(&on);
        assert_eq!(off["replicas"], 1);
        assert_eq!(
            off["placementSwarm"],
            json!({"Constraints": ["node.labels.zone==a"]})
        );
        assert_eq!(off["rollbackConfigSwarm"]["Order"], "start-first");
    }

    #[test]
    fn health_tells_why_replicas_are_not_spread() {
        let on = |node: &str| (node.to_string(), "running".to_string());
        assert!(health(2, &[on("a"), on("b")], 2)["degraded"].is_null());
        assert_eq!(health(2, &[on("a"), on("a")], 2)["canRebalance"], true);
        assert_eq!(
            health(2, &[on("a")], 2)["degraded"],
            "1 of 2 replicas running."
        );
    }
}
