//! Measurements in the table and the shape of Dokploy, averaged over longer steps as they get older.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{Duration, NaiveDateTime, Utc};
use serde_json::{Map, Value, json};

use super::{Detail, hundredths};
use crate::App;
use crate::error::{AppResult, bad};

/// Which rows are averaged into which, and over how many minutes.
const STEPS: [(&str, &str, i64); 4] = [
    ("1m", "10m", 10),
    ("10m", "20m", 20),
    ("20m", "120m", 120),
    ("120m", "480m", 480),
];

/// How many hours rows of each kind are kept.
const KEPT: [(&str, i64); 5] = [
    ("1m", 1),
    ("10m", 12),
    ("20m", 24),
    ("120m", 7 * 24),
    ("480m", 30 * 24),
];

/// The ranges to choose from: the rows they use, their hours and the minutes between two points.
const RANGES: [(&str, &str, i64, i64); 5] = [
    ("1h", "1m", 1, 1),
    ("12h", "10m", 12, 10),
    ("24h", "20m", 24, 20),
    ("7d", "120m", 7 * 24, 120),
    ("30d", "480m", 30 * 24, 480),
];

type Metric = (NaiveDateTime, Value, Value, Value);

pub(super) async fn save(app: &App, server: &str, detail: &Detail) -> AppResult<()> {
    let now = Utc::now().naive_utc();
    insert(
        app,
        server,
        "1m",
        now,
        &detail.info,
        &detail.host,
        &json!(detail.containers),
    )
    .await
}

async fn insert(
    app: &App,
    server: &str,
    kind: &str,
    at: NaiveDateTime,
    info: &Value,
    host: &Value,
    containers: &Value,
) -> AppResult<()> {
    sqlx::query(
        r#"insert into agent_metric ("serverId", type, info, host, containers, "createdAt")
           values (nullif($1, 'local'), $2::"agentMetricType", $3, $4, $5, $6)"#,
    )
    .bind(server)
    .bind(kind)
    .bind(info)
    .bind(host)
    .bind(containers)
    .bind(at)
    .execute(&app.pool)
    .await?;
    Ok(())
}

async fn rows(app: &App, server: &str, kind: &str, since: NaiveDateTime) -> AppResult<Vec<Metric>> {
    Ok(sqlx::query_as(
        r#"select "createdAt", info, host, containers from agent_metric
           where "serverId" is not distinct from nullif($1, 'local') and type = $2::"agentMetricType" and "createdAt" >= $3
           order by "createdAt""#,
    )
    .bind(server)
    .bind(kind)
    .bind(since)
    .fetch_all(&app.pool)
    .await?)
}

/// The average of all numbers. Text comes from the last item.
fn average(items: &[&Value], count: usize) -> Value {
    let Some(Value::Object(last)) = items.last() else {
        return Value::Null;
    };
    let mean = |read: &dyn Fn(&Value) -> Option<f64>| {
        hundredths(items.iter().filter_map(|i| read(i)).sum::<f64>() / count as f64)
    };
    last.iter()
        .map(|(key, value)| {
            let value = match value {
                Value::Number(_) => mean(&|i| i[key].as_f64()).into(),
                Value::Array(list) => (0..list.len())
                    .map(|n| mean(&|i| i[key][n].as_f64()))
                    .collect(),
                other => other.clone(),
            };
            (key.clone(), value)
        })
        .collect::<Map<_, _>>()
        .into()
}

/// A container that is missing in a measurement used nothing then. Otherwise a replaced container
/// would count twice in the total of its service.
fn average_containers(rows: &[&Value]) -> Value {
    let mut named: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
    for container in rows.iter().filter_map(|r| r.as_array()).flatten() {
        let name = container["name"].as_str().unwrap_or("");
        named.entry(name).or_default().push(container);
    }
    named.values().map(|c| average(c, rows.len())).collect()
}

pub(super) async fn roll_up(app: &App) -> AppResult<()> {
    let now = Utc::now().naive_utc();
    let servers: Vec<String> =
        sqlx::query_scalar(r#"select distinct coalesce("serverId", 'local') from agent_metric"#)
            .fetch_all(&app.pool)
            .await?;
    for server in servers {
        for (from, to, minutes) in STEPS {
            let last: Option<NaiveDateTime> = sqlx::query_scalar(
                r#"select max("createdAt") from agent_metric
                   where "serverId" is not distinct from nullif($1, 'local') and type = $2::"agentMetricType""#,
            )
            .bind(&server)
            .bind(to)
            .fetch_one(&app.pool)
            .await?;
            let found = rows(app, &server, from, last.unwrap_or_default()).await?;
            let Some(start) = last.or(found.first().map(|r| r.0)) else {
                continue;
            };
            let mut windows: BTreeMap<NaiveDateTime, Vec<&Metric>> = BTreeMap::new();
            for row in &found {
                let passed = (row.0 - start).num_seconds() / (minutes * 60);
                let end = start + Duration::minutes((passed + 1) * minutes);
                if end <= now {
                    windows.entry(end).or_default().push(row);
                }
            }
            for (end, rows) in windows {
                let hosts: Vec<&Value> = rows.iter().map(|r| &r.2).collect();
                let containers: Vec<&Value> = rows.iter().map(|r| &r.3).collect();
                let info = rows.last().map_or(&Value::Null, |r| &r.1);
                let host = average(&hosts, hosts.len());
                let containers = average_containers(&containers);
                insert(app, &server, to, end, info, &host, &containers).await?;
            }
        }
    }
    for (kind, hours) in KEPT {
        sqlx::query(
            r#"delete from agent_metric where type = $1::"agentMetricType" and "createdAt" < $2"#,
        )
        .bind(kind)
        .bind(now - Duration::hours(hours))
        .execute(&app.pool)
        .await?;
    }
    Ok(())
}

async fn in_range(app: &App, server: &str, range: &str) -> AppResult<(Vec<Metric>, i64)> {
    let Some((_, kind, hours, minutes)) = RANGES.iter().find(|r| r.0 == range) else {
        return bad("This range is not known.");
    };
    let since = Utc::now().naive_utc() - Duration::hours(*hours);
    Ok((rows(app, server, kind, since).await?, minutes * 60_000))
}

/// One point per step, at the start of the step.
fn points(items: Vec<(NaiveDateTime, Value)>, step: i64) -> Value {
    let mut steps: BTreeMap<i64, Vec<Value>> = BTreeMap::new();
    for (at, item) in items {
        let at = at.and_utc().timestamp_millis();
        steps.entry(at - at % step).or_default().push(item);
    }
    steps
        .into_iter()
        .map(|(at, items)| {
            let mut point = average(&items.iter().collect::<Vec<_>>(), items.len());
            point["timestamp"] = at.into();
            point
        })
        .collect()
}

pub async fn is_on(app: &App, server: &str) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar("select exists (select 1 from opendeploy.monitor where server_id = $1)")
            .bind(server)
            .fetch_one(&app.pool)
            .await?,
    )
}

fn number(container: &Value, key: &str) -> f64 {
    container[key].as_f64().unwrap_or(0.0)
}

pub async fn host(app: &App, server: &str, range: &str, ip: Option<String>) -> AppResult<Value> {
    let (rows, step) = in_range(app, server, range).await?;
    let names: BTreeSet<&str> = rows
        .iter()
        .flat_map(|r| r.3.as_array().into_iter().flatten())
        .filter_map(|c| c["name"].as_str())
        .collect();
    let series = |value: &dyn Fn(&Value) -> f64| {
        let items = rows.iter().map(|row| {
            let mut point: Map<String, Value> =
                names.iter().map(|n| (n.to_string(), 0.0.into())).collect();
            for c in row.3.as_array().into_iter().flatten() {
                let name = c["name"].as_str().unwrap_or("");
                point.insert(name.into(), hundredths(value(c)).into());
            }
            (row.0, point.into())
        });
        points(items.collect(), step)
    };
    Ok(json!({
        "enabled": is_on(app, server).await?,
        "ip": ip,
        "info": rows.last().map(|r| &r.1),
        "docker": {
            "cpu": series(&|c| number(c, "cpu")),
            "memory": series(&|c| number(c, "memUsed")),
            "network": series(&|c| number(c, "netRx") + number(c, "netTx")),
        },
        "points": points(rows.iter().map(|r| (r.0, r.2.clone())).collect(), step),
    }))
}

pub async fn latest_containers(app: &App, server: &str) -> AppResult<Value> {
    let since = Utc::now().naive_utc() - Duration::hours(1);
    let Some((at, _, _, containers)) = rows(app, server, "1m", since).await?.pop() else {
        return Ok(json!({"timestamp": null, "containers": []}));
    };
    let mut containers = match containers {
        Value::Array(list) => list,
        _ => Vec::new(),
    };
    containers.sort_by(|a, b| number(b, "cpu").total_cmp(&number(a, "cpu")));
    Ok(json!({"timestamp": at.and_utc().timestamp_millis(), "containers": containers}))
}

/// Whether a container is `name`, or belongs to the service or Compose service of that name.
fn is_named(container: &Value, name: &str) -> bool {
    let service = container["service"].as_str();
    container["name"] == name
        || service == Some(name)
        || service.is_some_and(|s| {
            name.strip_prefix(s)
                .is_some_and(|rest| rest.starts_with('.'))
        })
}

fn belongs(container: &Value, service: &str) -> bool {
    container["service"] == service
        || container["project"] == service
        || container["service"].as_str().is_some_and(|s| {
            s.strip_prefix(service)
                .is_some_and(|rest| rest.starts_with('_'))
        })
}

/// The processor and memory that the containers of a service use, if it has any.
pub fn used_by(containers: &Value, service: &str) -> Option<(f64, f64)> {
    let own: Vec<&Value> = containers
        .as_array()?
        .iter()
        .filter(|c| belongs(c, service))
        .collect();
    let sum = |key| own.iter().map(|c| number(c, key)).sum();
    (!own.is_empty()).then(|| (sum("cpu"), sum("memUsed")))
}

/// The load of the containers of one name, or of all within `service`.
pub async fn container(
    app: &App,
    server: &str,
    name: Option<&str>,
    range: &str,
    service: Option<&str>,
) -> AppResult<Value> {
    let (rows, step) = in_range(app, server, range).await?;
    let items = rows.iter().filter_map(|row| {
        let found: Vec<&Value> = row
            .3
            .as_array()?
            .iter()
            .filter(|c| {
                name.is_none_or(|n| is_named(c, n)) && service.is_none_or(|s| belongs(c, s))
            })
            .collect();
        if found.is_empty() {
            return None;
        }
        let mut point = json!({"replicas": found.len()});
        for key in [
            "cpu",
            "memUsed",
            "memLimit",
            "netRx",
            "netTx",
            "diskRead",
            "diskWrite",
        ] {
            point[key] = hundredths(found.iter().map(|c| number(c, key)).sum()).into();
        }
        // A container without a limit reports all the memory of the server.
        let most = number(&row.2, "memTotal");
        if most > 0.0 && number(&point, "memLimit") > most {
            point["memLimit"] = most.into();
        }
        Some((row.0, point))
    });
    let points = points(items.collect(), step);
    Ok(json!({"enabled": is_on(app, server).await?, "points": points}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn averages_cover_numbers_and_lists() {
        let (a, b) = (
            json!({"cpu": 10.0, "load": [1.0, 2.0], "name": "old"}),
            json!({"cpu": 20.0, "load": [3.0, 4.0], "name": "new"}),
        );
        assert_eq!(
            average(&[&a, &b], 2),
            json!({"cpu": 15.0, "load": [2.0, 3.0], "name": "new"})
        );
    }

    #[test]
    fn a_replaced_container_does_not_count_twice() {
        let (a, b) = (
            json!([{"name": "x.1", "cpu": 10.0}]),
            json!([{"name": "x.2", "cpu": 10.0}]),
        );
        assert_eq!(
            average_containers(&[&a, &b]),
            json!([{"name": "x.1", "cpu": 5.0}, {"name": "x.2", "cpu": 5.0}])
        );
    }

    #[test]
    fn containers_are_found_by_name_and_service() {
        let c = json!({"name": "shop-1.1.abc", "service": "shop-1", "project": "p"});
        assert!(
            is_named(&c, "shop-1") && is_named(&c, "shop-1.1.abc") && is_named(&c, "shop-1.2.x")
        );
        assert!(!is_named(&c, "shop") && !is_named(&c, "shop-12"));
        assert!(belongs(&c, "shop-1") && belongs(&c, "p") && !belongs(&c, "shop"));
    }
}
