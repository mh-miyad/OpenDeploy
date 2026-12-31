//! Turns rows into the nested JSON of the interface: columns under the names Dokploy's schema gives
//! them, relations inside, and secrets left out.

use std::collections::HashMap;

use serde_json::{Map, Value};
use sqlx::AssertSqlSafe;

use super::details::MASK;
use crate::App;
use crate::error::AppResult;
use crate::swarm;

pub struct Table {
    pub name: &'static str,
    /// The column with the key.
    pub id: &'static str,
    pub order: &'static str,
    /// Columns with underscores that become camel case.
    snake: bool,
    renamed: &'static [(&'static str, &'static str)],
    hidden: &'static [&'static str],
    /// Secrets of which only `MASK` is shown, so that a form knows that there is one.
    masked: &'static [&'static str],
    encrypted: &'static [&'static str],
    /// Empty texts in Dokploy, which its forms cannot take as null.
    blank: &'static [&'static str],
}

const fn table(name: &'static str, id: &'static str, order: &'static str) -> Table {
    Table {
        name,
        id,
        order,
        snake: false,
        renamed: &[],
        hidden: &[],
        masked: &[],
        encrypted: &[],
        blank: &[],
    }
}

const ENV: &[&str] = &["env"];
const NEWEST: &str = r#""createdAt" desc"#;
const OLDEST: &str = r#""createdAt""#;

pub static PROJECT: Table = Table {
    encrypted: ENV,
    ..table("project", "projectId", NEWEST)
};
pub static ENVIRONMENT: Table = Table {
    encrypted: ENV,
    ..table("environment", "environmentId", OLDEST)
};
pub static APPLICATION: Table = Table {
    renamed: &[("certificateType", "previewCertificateType")],
    encrypted: &[
        "env",
        "buildArgs",
        "buildSecrets",
        "previewEnv",
        "previewBuildArgs",
        "previewBuildSecrets",
    ],
    ..table("application", "applicationId", OLDEST)
};
pub static COMPOSE: Table = Table {
    encrypted: ENV,
    ..table("compose", "composeId", OLDEST)
};
static POSTGRES: Table = Table {
    encrypted: ENV,
    ..table("postgres", "postgresId", OLDEST)
};
static MYSQL: Table = Table {
    renamed: &[("rootPassword", "databaseRootPassword")],
    encrypted: ENV,
    ..table("mysql", "mysqlId", OLDEST)
};
static MARIADB: Table = Table {
    renamed: &[("rootPassword", "databaseRootPassword")],
    encrypted: ENV,
    ..table("mariadb", "mariadbId", OLDEST)
};
static MONGO: Table = Table {
    encrypted: ENV,
    ..table("mongo", "mongoId", OLDEST)
};
static REDIS: Table = Table {
    renamed: &[("password", "databasePassword")],
    encrypted: ENV,
    ..table("redis", "redisId", OLDEST)
};
static LIBSQL: Table = Table {
    encrypted: ENV,
    ..table("libsql", "libsqlId", OLDEST)
};
pub static DOMAIN: Table = table("domain", "domainId", OLDEST);
pub static DEPLOYMENT: Table = Table {
    blank: &["description"],
    ..table("deployment", "deploymentId", NEWEST)
};
pub static PREVIEW: Table = table("preview_deployments", "previewDeploymentId", NEWEST);
pub static MOUNT: Table = table("mount", "mountId", r#""mountPath""#);
pub static PORT: Table = table("port", "portId", r#""publishedPort""#);
pub static REDIRECT: Table = table("redirect", "redirectId", OLDEST);
pub static SECURITY: Table = table("security", "securityId", OLDEST);
pub static BACKUP: Table = table("backup", "backupId", r#""backupId""#);
pub static VOLUME_BACKUP: Table = Table {
    blank: &["serviceName"],
    ..table("volume_backup", "volumeBackupId", NEWEST)
};
pub static SCHEDULE: Table = Table {
    blank: &["serviceName", "script"],
    ..table("schedule", "scheduleId", OLDEST)
};
pub static DESTINATION: Table = Table {
    hidden: &["accessKey", "secretAccessKey", "encryptionKey"],
    ..table("destination", "destinationId", NEWEST)
};
/// The same for the page where storage is set up.
pub static STORAGE: Table = Table {
    encrypted: &["encryptionKey"],
    masked: &["secretAccessKey"],
    ..table("destination", "destinationId", NEWEST)
};
pub static AI: Table = Table {
    masked: &["apiKey"],
    ..table("ai", "aiId", OLDEST)
};
pub static SERVER: Table = Table {
    hidden: &["agentConfig"],
    ..table("server", "serverId", NEWEST)
};
pub static SSH_KEY: Table = Table {
    hidden: &["privateKey"],
    ..table("ssh-key", "sshKeyId", NEWEST)
};
pub static REGISTRY: Table = Table {
    renamed: &[("selfHosted", "registryType")],
    hidden: &["password"],
    ..table("registry", "registryId", NEWEST)
};
pub static TAG: Table = table("tag", "tagId", OLDEST);
pub static PROJECT_TAG: Table = table("project_tag", "id", "id");
pub static GIT_PROVIDER: Table = Table {
    hidden: &["excludedRepositories"],
    ..table("git_provider", "gitProviderId", NEWEST)
};
pub static GITHUB: Table = Table {
    hidden: &[
        "githubClientSecret",
        "githubPrivateKey",
        "githubWebhookSecret",
    ],
    ..table("github", "githubId", r#""githubId""#)
};
pub static GITLAB: Table = Table {
    snake: true,
    hidden: &["secret", "accessToken", "refreshToken"],
    ..table("gitlab", "gitlabId", r#""gitlabId""#)
};
pub static GITEA: Table = Table {
    snake: true,
    hidden: &["clientSecret", "accessToken", "refreshToken"],
    ..table("gitea", "giteaId", r#""giteaId""#)
};
pub static BITBUCKET: Table = Table {
    hidden: &["appPassword", "apiToken"],
    ..table("bitbucket", "bitbucketId", r#""bitbucketId""#)
};
pub static AZURE: Table = Table {
    hidden: &["personalAccessToken"],
    ..table("azure_devops", "azureDevopsId", r#""azureDevopsId""#)
};
pub static MEMBER: Table = Table {
    snake: true,
    renamed: &[
        ("accesedProjects", "accessedProjects"),
        ("accesedServices", "accessedServices"),
    ],
    ..table("member", "id", "created_at")
};
pub static ORGANIZATION: Table = Table {
    snake: true,
    hidden: &["metadata"],
    ..table("organization", "id", "created_at")
};
pub static INVITATION: Table = Table {
    snake: true,
    ..table("invitation", "id", "status desc, expires_at desc")
};

pub static KEY: Table = Table {
    snake: true,
    ..table("apikey", "id", "created_at desc")
};

/// The eight kinds of services: the key in lists, the table and the column with the state.
pub static SERVICES: [(&str, &Table, &str); 8] = [
    ("applications", &APPLICATION, "applicationStatus"),
    ("compose", &COMPOSE, "composeStatus"),
    ("libsql", &LIBSQL, "applicationStatus"),
    ("mariadb", &MARIADB, "applicationStatus"),
    ("mongo", &MONGO, "applicationStatus"),
    ("mysql", &MYSQL, "applicationStatus"),
    ("postgres", &POSTGRES, "applicationStatus"),
    ("redis", &REDIS, "applicationStatus"),
];

pub fn service(name: &str) -> Option<&'static Table> {
    SERVICES
        .iter()
        .map(|(_, table, _)| *table)
        .find(|t| t.name == name)
}

pub fn camel(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut upper = false;
    for c in name.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.extend(c.to_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// PostgreSQL leaves out the time zone, and browsers would then assume their own.
pub fn with_zone(key: &str, value: Value) -> Value {
    match value {
        Value::String(s)
            if key.ends_with("At")
                && s.len() >= 19
                && s.as_bytes()[10] == b'T'
                && !s.ends_with('Z')
                && !s[19..].contains(['+', '-']) =>
        {
            Value::String(s + "Z")
        }
        other => other,
    }
}

impl Table {
    /// Names and cleans the columns of one row.
    pub fn shape(&self, row: Value) -> AppResult<Value> {
        let Value::Object(row) = row else {
            return Ok(row);
        };
        let mut out = Map::with_capacity(row.len());
        for (column, value) in row {
            let key = match self.renamed.iter().find(|(from, _)| *from == column) {
                Some((_, to)) => to.to_string(),
                None if self.snake => camel(&column),
                None => column,
            };
            if self.hidden.contains(&key.as_str()) {
                continue;
            }
            let value = if self.masked.contains(&key.as_str()) {
                match value.as_str() {
                    None | Some("") => value,
                    Some(_) => MASK.into(),
                }
            } else if self.encrypted.contains(&key.as_str()) && value.is_string() {
                swarm::decrypt(value.as_str())?.into()
            } else if value.is_null() && self.blank.contains(&key.as_str()) {
                "".into()
            } else {
                with_zone(&key, value)
            };
            out.insert(key, value);
        }
        Ok(out.into())
    }
}

/// The rows whose `column` is one of `ids`.
pub async fn find(app: &App, t: &Table, column: &str, ids: &[String]) -> AppResult<Vec<Value>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows: Vec<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"select to_jsonb(t) from "{}" t where t."{column}"::text = any($1) order by {}"#,
        t.name, t.order
    )))
    .bind(ids)
    .fetch_all(&app.pool)
    .await?;
    rows.into_iter().map(|row| t.shape(row)).collect()
}

pub fn ids(rows: &[Value], key: &str) -> Vec<String> {
    let mut ids: Vec<String> = rows
        .iter()
        .filter_map(|r| r[key].as_str().map(str::to_string))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

/// Puts the row that `key` of each parent names under `name`, or null.
pub async fn one(
    app: &App,
    parents: &mut [Value],
    name: &str,
    key: &str,
    t: &Table,
) -> AppResult<()> {
    let found = find(app, t, t.id, &ids(parents, key)).await?;
    place(parents, name, key, t.id, found);
    Ok(())
}

pub fn place(parents: &mut [Value], name: &str, key: &str, id: &str, rows: Vec<Value>) {
    let rows: HashMap<String, Value> = rows
        .into_iter()
        .filter_map(|r| Some((r[id].as_str()?.to_string(), r)))
        .collect();
    for parent in parents {
        parent[name] = parent[key]
            .as_str()
            .and_then(|id| rows.get(id))
            .cloned()
            .unwrap_or_default();
    }
}

/// Puts the rows whose `column` names a parent into the list `name` of that parent.
pub async fn many(
    app: &App,
    parents: &mut [Value],
    name: &str,
    id: &str,
    t: &Table,
    column: &str,
) -> AppResult<()> {
    let found = find(app, t, column, &ids(parents, id)).await?;
    group(parents, name, id, column, found);
    Ok(())
}

pub fn group(parents: &mut [Value], name: &str, id: &str, column: &str, rows: Vec<Value>) {
    let mut lists: HashMap<String, Vec<Value>> = HashMap::new();
    for row in rows {
        if let Some(parent) = row[column].as_str().map(str::to_string) {
            lists.entry(parent).or_default().push(row);
        }
    }
    for parent in parents {
        let list = parent[id].as_str().and_then(|id| lists.remove(id));
        parent[name] = list.unwrap_or_default().into();
    }
}

/// Only the named keys of a row.
pub fn pick(row: &Value, keys: &[&str]) -> Value {
    if row.is_null() {
        return Value::Null;
    }
    keys.iter()
        .map(|k| (k.to_string(), row[*k].clone()))
        .collect::<Map<_, _>>()
        .into()
}

/// Replaces a nested row by a few of its keys.
pub fn trim(rows: &mut [Value], name: &str, keys: &[&str]) {
    for row in rows {
        let short = pick(&row[name], keys);
        row[name] = short;
    }
}

pub fn only(mut rows: Vec<Value>) -> AppResult<Value> {
    if rows.is_empty() {
        return Err(crate::error::AppError::NotFound);
    }
    Ok(rows.swap_remove(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rows_get_the_names_of_the_interface() {
        let row = MEMBER
            .shape(json!({"user_id": "u", "accesedProjects": ["p"], "created_at": "2026-01-02T03:04:05.6"}))
            .unwrap();
        assert_eq!(
            row,
            json!({"userId": "u", "accessedProjects": ["p"], "createdAt": "2026-01-02T03:04:05.6Z"})
        );
        let row = REGISTRY
            .shape(json!({"registryId": "r", "password": "x", "selfHosted": "cloud"}))
            .unwrap();
        assert_eq!(row, json!({"registryId": "r", "registryType": "cloud"}));
    }

    #[test]
    fn times_with_a_zone_stay_as_they_are() {
        for time in ["2026-01-02T03:04:05Z", "2026-01-02T03:04:05+00:00", ""] {
            assert_eq!(with_zone("createdAt", time.into()), time);
        }
        assert_eq!(
            with_zone("name", "2026-01-02T03:04:05".into()),
            "2026-01-02T03:04:05"
        );
    }

    #[test]
    fn children_find_their_parents() {
        let mut parents = vec![json!({"id": "a", "x": "1"}), json!({"id": "b", "x": null})];
        let rows = vec![json!({"p": "a", "n": 1}), json!({"p": "a", "n": 2})];
        group(&mut parents, "rows", "id", "p", rows);
        assert_eq!(parents[0]["rows"].as_array().unwrap().len(), 2);
        assert_eq!(parents[1]["rows"], json!([]));
        place(&mut parents, "one", "x", "id", vec![json!({"id": "1"})]);
        assert_eq!(parents[0]["one"]["id"], "1");
        assert_eq!(parents[1]["one"], Value::Null);
    }
}
