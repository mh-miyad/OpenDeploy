//! Project export and import, in the file format of Dokploy: a JSON envelope around the project,
//! compressed and sealed with a passphrase.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{Engine, engine::general_purpose::STANDARD};
use rand::Rng;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, PgConnection};

use crate::access::{Actor, Created};
use crate::api::Input;
use crate::error::{AppError, AppResult, bad};
use crate::util::{is_docker_name, now_iso, random};
use crate::{App, crypto, domains, servers, swarm, traefik};

const FORMAT: &str = "dokploy-project-export";
const VERSION: u64 = 1;
const MIN_PASSPHRASE: usize = 12;
/// Of the file, and of its content once unpacked. A small file must not unpack into all memory.
const MAX_BYTES: usize = 32 << 20;
const INVALID: &str = "This file is not a valid Dokploy project export";

/// Dokploy's service types in the order in which it writes them, with what belongs to each.
const KINDS: [(&str, &[&str]); 8] = [
    (
        "application",
        &["domains", "mounts", "redirects", "security", "ports"],
    ),
    ("postgres", &["mounts"]),
    ("mysql", &["mounts"]),
    ("mariadb", &["mounts"]),
    ("mongo", &["mounts"]),
    ("redis", &["mounts"]),
    ("compose", &["domains", "mounts"]),
    ("libsql", &["mounts"]),
];

const CHILDREN: [(&str, &str, &str); 5] = [
    ("domains", "domain", "domainId"),
    ("mounts", "mount", "mountId"),
    ("redirects", "redirect", "redirectId"),
    ("security", "security", "securityId"),
    ("ports", "port", "portId"),
];

/// What belongs to the organization or server it came from.
const DROPPED: [&str; 16] = [
    "createdAt",
    "serverId",
    "buildServerId",
    "githubId",
    "gitlabId",
    "giteaId",
    "bitbucketId",
    "azureDevopsId",
    "refreshToken",
    "registryId",
    "buildRegistryId",
    "rollbackRegistryId",
    "customGitSSHKeyId",
    "networkIds",
    "organizationId",
    "assignedTo",
];

const DB_PORTS: [&str; 3] = ["externalPort", "externalGRPCPort", "externalAdminPort"];

const VARIABLES: [&str; 6] = [
    "env",
    "buildArgs",
    "buildSecrets",
    "previewEnv",
    "previewBuildArgs",
    "previewBuildSecrets",
];

/// Columns that are called otherwise in Dokploy's code, as (table, column, name in the file).
const RENAMED: [(&str, &str, &str); 4] = [
    ("application", "certificateType", "previewCertificateType"),
    ("mysql", "rootPassword", "databaseRootPassword"),
    ("mariadb", "rootPassword", "databaseRootPassword"),
    ("redis", "password", "databasePassword"),
];

pub async fn run(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    if !actor.is_admin() {
        return Err(AppError::Forbidden(
            "Only organization owners and admins can export and import projects.",
        ));
    }
    let passphrase = i.text("passphrase");
    if passphrase.chars().count() < MIN_PASSPHRASE {
        return bad("The passphrase must be at least 12 characters long.");
    }
    match action {
        "export" => export(app, actor, i, passphrase).await,
        "importPreview" => {
            let (exported_at, payload) = read(i.text("bundle"), passphrase).await?;
            Ok(preview(&exported_at, &payload))
        }
        "import" => {
            let server = i.text("serverId");
            let server = match server.as_str() {
                "" => {
                    servers::check(app, actor, "local").await?;
                    None
                }
                id => {
                    servers::check(app, actor, id).await?;
                    (id != "local").then(|| id.to_string())
                }
            };
            let (_, payload) = read(i.text("bundle"), passphrase).await?;
            import(app, actor, payload, server).await
        }
        _ => Err(AppError::NotFound),
    }
}

async fn key(passphrase: String, salt: Vec<u8>) -> AppResult<[u8; 32]> {
    tokio::task::spawn_blocking(move || {
        let params = scrypt::Params::new(15, 8, 1, 32).expect("fixed parameters are valid");
        let mut key = [0; 32];
        scrypt::scrypt(passphrase.as_bytes(), &salt, &params, &mut key)
            .expect("32 bytes can be derived");
        key
    })
    .await
    .map_err(|e| anyhow::Error::from(e).into())
}

fn aad() -> String {
    format!("{FORMAT}:{VERSION}")
}

async fn seal(json: &str, passphrase: String, name: &str, at: &str) -> AppResult<String> {
    let mut salt = [0; 16];
    let mut iv = [0; 12];
    rand::rng().fill_bytes(&mut salt);
    rand::rng().fill_bytes(&mut iv);
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gzip.write_all(json.as_bytes())
        .map_err(anyhow::Error::from)?;
    let packed = gzip.finish().map_err(anyhow::Error::from)?;
    let cipher = Aes256Gcm::new(&key(passphrase, salt.to_vec()).await?.into());
    let sealed = cipher
        .encrypt(
            &Nonce::from(iv),
            Payload {
                msg: &packed,
                aad: aad().as_bytes(),
            },
        )
        .expect("encrypting in memory cannot fail");
    let (data, tag) = sealed.split_at(sealed.len() - 16);
    Ok(json!({
        "format": FORMAT, "formatVersion": VERSION, "exportedAt": at, "projectName": name,
        "kdf": {"salt": STANDARD.encode(salt)}, "iv": STANDARD.encode(iv),
        "tag": STANDARD.encode(tag), "data": STANDARD.encode(data),
    })
    .to_string())
}

/// The time of the export and the checked content.
async fn read(bundle: String, passphrase: String) -> AppResult<(String, Value)> {
    if bundle.len() > MAX_BYTES {
        return bad("This file is too large to be imported.");
    }
    let envelope: Value =
        serde_json::from_str(&bundle).map_err(|_| AppError::BadRequest(INVALID.into()))?;
    let text = |v: &Value| v.as_str().map(str::to_string);
    let (Some(FORMAT), Some(version), Some(at)) = (
        envelope["format"].as_str(),
        envelope["formatVersion"].as_u64(),
        text(&envelope["exportedAt"]),
    ) else {
        return bad(INVALID);
    };
    if version > VERSION {
        return bad(
            "This bundle was created by a newer version of Dokploy. Upgrade before importing it.",
        );
    }
    let wrong = "Failed to decrypt: wrong passphrase or corrupted bundle";
    let part = |v: &Value| v.as_str().and_then(|t| STANDARD.decode(t).ok());
    let (Some(salt), Some(iv), Some(tag), Some(mut data)) = (
        part(&envelope["kdf"]["salt"]),
        part(&envelope["iv"]),
        part(&envelope["tag"]),
        part(&envelope["data"]),
    ) else {
        return bad(INVALID);
    };
    let Ok(iv) = <[u8; 12]>::try_from(iv) else {
        return bad(wrong);
    };
    if tag.len() != 16 {
        return bad(wrong);
    }
    data.extend(tag);
    let cipher = Aes256Gcm::new(&key(passphrase, salt).await?.into());
    let Ok(packed) = cipher.decrypt(
        &Nonce::from(iv),
        Payload {
            msg: &data,
            aad: aad().as_bytes(),
        },
    ) else {
        return bad(wrong);
    };
    let mut json = Vec::new();
    flate2::read::GzDecoder::new(packed.as_slice())
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut json)
        .map_err(|_| AppError::BadRequest(wrong.into()))?;
    if json.len() > MAX_BYTES {
        return bad("This file is too large to be imported.");
    }
    let payload: Value =
        serde_json::from_slice(&json).map_err(|_| AppError::BadRequest(INVALID.into()))?;
    check(&payload)?;
    Ok((at, payload))
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text<'a>(row: &'a Value, field: &str) -> &'a str {
    row[field].as_str().unwrap_or("")
}

/// App names become names of services and of folders on the server.
fn is_app_name(name: &str) -> bool {
    name.len() <= 63 && is_docker_name(name)
}

fn is_name(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 200 && !name.chars().any(char::is_control)
}

fn check(payload: &Value) -> AppResult<()> {
    let arrays = ["tags", "environments", "services", "warnings"];
    if !payload["project"].is_object() || arrays.iter().any(|k| !payload[*k].is_array()) {
        return bad(INVALID);
    }
    let (environments, services) = (list(&payload["environments"]), list(&payload["services"]));
    if environments.len() > 100 || services.len() > 500 || list(&payload["tags"]).len() > 100 {
        return bad("This file holds more than can be imported at once.");
    }
    if !is_name(text(&payload["project"], "name")) {
        return bad("The project in this file has no usable name.");
    }
    if environments
        .iter()
        .any(|e| !is_name(text(e, "name")) || text(e, "environmentId").is_empty())
        || list(&payload["tags"])
            .iter()
            .any(|t| !is_name(text(t, "name")))
        || list(&payload["warnings"]).iter().any(|w| !w.is_string())
    {
        return bad(INVALID);
    }
    let mut seen = HashSet::new();
    for service in services {
        let Some((_, children)) = KINDS.iter().find(|(k, _)| *k == text(service, "kind")) else {
            return bad(INVALID);
        };
        let app_name = text(service, "appName");
        if !is_name(text(service, "name")) || !is_app_name(app_name) || !seen.insert(app_name) {
            return bad(format!(
                "The file holds a service with an unusable name or app name: {app_name}"
            ));
        }
        for child in *children {
            let rows = &service[*child];
            if !rows.is_null() && !rows.is_array() {
                return bad(INVALID);
            }
            if list(rows).len() > 200 || list(rows).iter().any(|r| !r.is_object()) {
                return bad(INVALID);
            }
        }
    }
    Ok(())
}

fn format_warning(raw: &str) -> String {
    let mut clauses = Vec::new();
    let mut start = 0;
    let mut in_quotes = false;
    for (idx, ch) in raw.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            ';' if !in_quotes => {
                let part = raw[start..idx].trim();
                if !part.is_empty() {
                    clauses.push(part);
                }
                start = idx + 1;
            }
            _ => {}
        }
    }
    let tail = raw[start..].trim();
    if !tail.is_empty() {
        clauses.push(tail);
    }
    let mut out = String::new();
    for clause in clauses {
        if !out.is_empty() {
            if !out.ends_with(['.', '!', '?']) {
                out.push('.');
            }
            out.push(' ');
            let mut chars = clause.chars();
            if let Some(first) = chars.next() {
                for upper in first.to_uppercase() {
                    out.push(upper);
                }
                out.push_str(chars.as_str());
            }
        } else {
            out.push_str(clause);
        }
    }
    out
}

fn format_warnings(raw: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut formatted = Vec::new();
    for item in raw {
        let note = format_warning(&item);
        if !note.is_empty() && seen.insert(note.clone()) {
            formatted.push(note);
        }
    }
    formatted
}

fn preview(exported_at: &str, payload: &Value) -> Value {
    let environments: Vec<Value> = list(&payload["environments"])
        .iter()
        .map(|e| {
            let services: Vec<Value> = list(&payload["services"])
                .iter()
                .filter(|s| s["environmentId"] == e["environmentId"])
                .map(|s| json!({"name": s["name"], "type": s["kind"]}))
                .collect();
            json!({"name": e["name"], "services": services})
        })
        .collect();
    let warnings = format_warnings(
        list(&payload["warnings"])
            .iter()
            .filter_map(|w| w.as_str().map(str::to_string)),
    );
    json!({
        "projectName": payload["project"]["name"], "exportedAt": exported_at,
        "environments": environments, "warnings": warnings,
    })
}

/// A row as Dokploy's code sees it: its names, readable variables and nothing of this installation.
fn outgoing(table: &str, mut row: Value) -> AppResult<Value> {
    let map = row.as_object_mut().expect("a table row is an object");
    for field in DROPPED {
        map.remove(field);
    }
    for (_, column, name) in RENAMED.iter().filter(|r| r.0 == table) {
        if let Some(value) = map.remove(*column) {
            map.insert((*name).into(), value);
        }
    }
    for field in VARIABLES {
        if let Some(value) = map.get_mut(field)
            && let Some(sealed) = value.as_str()
        {
            *value = crypto::decrypt(sealed)?.into();
        }
    }
    Ok(row)
}

async fn rows(app: &App, table: &str, column: &str, id: &str) -> AppResult<Vec<Value>> {
    let order = match table {
        "mount" | "port" | "redirect" | "security" => "",
        _ => r#"order by t."createdAt""#,
    };
    Ok(sqlx::query_scalar(AssertSqlSafe(format!(
        r#"select to_jsonb(t) from "{table}" t where "{column}" = $1 {order}"#
    )))
    .bind(id)
    .fetch_all(&app.pool)
    .await?)
}

async fn export(app: &App, actor: &Actor, i: &Input, passphrase: String) -> AppResult<Value> {
    let id = i.text("projectId");
    let project: Value = sqlx::query_scalar(
        r#"select to_jsonb(p) from project p where "projectId" = $1 and "organizationId" = $2"#,
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let only: Option<HashSet<String>> = match i.has("serviceIds") {
        true => Some(i.list("serviceIds")?.into_iter().collect()),
        false => None,
    };
    let name = text(&project, "name").to_string();
    let mut warnings = vec![
        "Backups, scheduled tasks, volume backups, deployments and the data in volumes and databases are not transferred.".to_string(),
        "Servers, registries, destinations, git providers, SSH keys, networks and certificates are not transferred. Services are created without them.".to_string(),
    ];
    let (mut environments, mut services) = (Vec::new(), Vec::new());
    for environment in rows(app, "environment", "projectId", &id).await? {
        let env_id = text(&environment, "environmentId").to_string();
        for (kind, children) in KINDS {
            let key = format!("{kind}Id");
            for row in rows(app, kind, "environmentId", &env_id).await? {
                let service_id = text(&row, &key).to_string();
                if only
                    .as_ref()
                    .is_some_and(|only| !only.contains(&service_id))
                {
                    continue;
                }
                warnings.extend(left_behind(kind, &row));
                let mut own = outgoing(kind, row)?;
                for child in children {
                    let (_, table, _) = CHILDREN.iter().find(|c| c.0 == *child).expect("known");
                    let mut list = Vec::new();
                    for mut row in rows(app, table, &key, &service_id).await? {
                        row.as_object_mut().expect("a row").remove("createdAt");
                        list.push(row);
                    }
                    own[*child] = list.into();
                }
                own["kind"] = kind.into();
                services.push(own);
            }
        }
        environments.push(outgoing("environment", environment)?);
    }
    let tags: Vec<Value> = sqlx::query_scalar(
        r#"select jsonb_build_object('name', t.name, 'color', t.color) from project_tag p
           join tag t using ("tagId") where p."projectId" = $1"#,
    )
    .bind(&id)
    .fetch_all(&app.pool)
    .await?;
    let payload = json!({
        "project": outgoing("project", project)?, "tags": tags,
        "environments": environments, "services": services, "warnings": warnings,
    });
    let at = now_iso();
    let content = seal(&payload.to_string(), passphrase, &name, &at).await?;
    Ok(json!({"filename": filename(&name, &at), "content": content}))
}

fn filename(name: &str, at: &str) -> String {
    let base: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    let base = base.split_whitespace().collect::<Vec<_>>().join("-");
    let base = if base.is_empty() { "project" } else { &base };
    format!("{base}-{}.dokploy", at.get(..10).unwrap_or(""))
}

fn left_behind(kind: &str, row: &Value) -> Vec<String> {
    let name = text(row, "name");
    let set = |fields: &[&str]| fields.iter().any(|f| !row[*f].is_null());
    let mut warnings = Vec::new();
    if set(&[
        "githubId",
        "gitlabId",
        "giteaId",
        "bitbucketId",
        "azureDevopsId",
    ]) {
        warnings.push(format!(
            "\"{name}\" uses a connected git provider. Reconnect it after importing."
        ));
    }
    if kind == "application" && row["sourceType"] == "drop" {
        warnings.push(format!(
            "\"{name}\" was deployed from an uploaded file, which is not included. Upload it again."
        ));
    }
    if set(&["registryId", "buildRegistryId", "rollbackRegistryId"]) {
        warnings.push(format!(
            "\"{name}\" uses a registry. Select it again after importing."
        ));
    }
    if set(&["customGitSSHKeyId"]) {
        warnings.push(format!(
            "\"{name}\" uses an SSH key. Select it again after importing."
        ));
    }
    if !list(&row["networkIds"]).is_empty() {
        warnings.push(format!(
            "\"{name}\" was attached to networks. Attach them again."
        ));
    }
    warnings
}

/// Replaces app names where they stand as a word of their own, longest first, so that "app-x" does
/// not match inside "myapp-x".
fn replace_app_names(text: &str, names: &HashMap<String, String>) -> String {
    let mut keys: Vec<&String> = names.keys().filter(|k| !k.is_empty()).collect();
    keys.sort_by_key(|k| std::cmp::Reverse(k.len()));
    let word = |c: char| c.is_ascii_alphanumeric() || "._-".contains(c);
    let (mut out, mut at, mut previous) = (String::new(), 0, None);
    while let Some(next) = text[at..].chars().next() {
        let found = keys
            .iter()
            .find(|k| !previous.is_some_and(word) && text[at..].starts_with(k.as_str()));
        match found {
            Some(key) => {
                out.push_str(&names[*key]);
                at += key.len();
                previous = key.chars().last();
            }
            None => {
                out.push(next);
                at += next.len_utf8();
                previous = Some(next);
            }
        }
    }
    out
}

fn new_app_name(old: &str) -> String {
    let base = old.rsplit_once('-').map_or(old, |(base, _)| base);
    let base: String = base.chars().take(56).collect();
    format!("{base}-{}", random(6).to_lowercase())
}

struct Columns(HashMap<String, (Vec<(String, bool)>, HashSet<String>)>);

impl Columns {
    /// The columns of a table with whether they may be empty, and those that point at another row.
    async fn of(
        &mut self,
        db: &mut PgConnection,
        table: &str,
    ) -> AppResult<&(Vec<(String, bool)>, HashSet<String>)> {
        if !self.0.contains_key(table) {
            let columns: Vec<(String, bool)> = sqlx::query_as(
                "select column_name::text, is_nullable = 'YES' from information_schema.columns
                 where table_schema = 'public' and table_name = $1",
            )
            .bind(table)
            .fetch_all(&mut *db)
            .await?;
            let references: Vec<String> = sqlx::query_scalar(
                r#"select a.attname::text from pg_constraint c
                   join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
                   where c.contype = 'f' and c.conrelid = format('public.%I', $1::text)::regclass"#,
            )
            .bind(table)
            .fetch_all(&mut *db)
            .await?;
            let references = references.into_iter().collect();
            self.0.insert(table.into(), (columns, references));
        }
        Ok(&self.0[table])
    }

    /// Stores what of a row of the file has a column here. `own` are the values this installation
    /// decides; nothing else may point at another row.
    async fn insert(
        &mut self,
        db: &mut PgConnection,
        table: &str,
        row: &Value,
        own: Vec<(&str, Value)>,
    ) -> AppResult<()> {
        let mut row = row.as_object().cloned().unwrap_or_default();
        let (columns, references) = self.of(db, table).await?;
        for (_, column, name) in RENAMED.iter().filter(|r| r.0 == table) {
            row.remove(*column);
            if let Some(value) = row.remove(*name) {
                row.insert((*column).into(), value);
            }
        }
        for field in DROPPED
            .iter()
            .copied()
            .chain(references.iter().map(String::as_str))
        {
            row.remove(field);
        }
        for field in VARIABLES {
            if let Some(value) = row.get_mut(field)
                && let Some(plain) = value.as_str()
            {
                // Text that is already sealed would be stored as it is and opened with our key.
                if plain.starts_with("enc:") {
                    return bad(INVALID);
                }
                *value = crypto::encrypt(plain).into();
            }
        }
        for (column, value) in own {
            row.insert(column.into(), value);
        }
        let mut stored = Map::new();
        for (column, nullable) in columns {
            if let Some(value) = row.remove(column)
                && (*nullable || !value.is_null())
            {
                stored.insert(column.clone(), value);
            }
        }
        let names = stored
            .keys()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", ");
        sqlx::query(AssertSqlSafe(format!(
            r#"insert into "{table}" ({names}) select {names} from jsonb_populate_record(null::"{table}", $1)"#
        )))
        .bind(Value::Object(stored))
        .execute(db)
        .await
        .map_err(|e| match e.as_database_error().and_then(|d| d.code()) {
            // Wrong types, unknown choices, missing values: the file, not the server, is at fault.
            Some(code) if code.starts_with("22") || code.starts_with("23") => {
                AppError::BadRequest(INVALID.into())
            }
            _ => e.into(),
        })?;
        Ok(())
    }
}

fn check_domain(row: &Value) -> AppResult<String> {
    let host = text(row, "host");
    let named = |v: &Value| {
        v.is_null()
            || v.as_str()
                .is_some_and(|n| n.is_empty() || is_docker_name(n))
    };
    let port_ok = row["port"].is_null() || row["port"].as_u64().is_some_and(|p| p > 0 && p < 65536);
    let paths_ok = ["path", "internalPath"]
        .iter()
        .all(|f| row[*f].is_null() || traefik::is_path(text(row, f)));
    let middlewares_ok = list(&row["middlewares"])
        .iter()
        .all(|m| m.as_str().is_some_and(|m| m.split('@').all(is_docker_name)));
    match traefik::ascii_host(host) {
        Some(host)
            if port_ok
                && paths_ok
                && middlewares_ok
                && named(&row["customCertResolver"])
                && named(&row["customEntrypoint"]) =>
        {
            Ok(host)
        }
        _ => bad(format!(
            "The file holds a domain that cannot be used: {host}"
        )),
    }
}

fn check_mount(row: &Value) -> AppResult<()> {
    match text(row, "type") {
        "file" => {
            let path = text(row, "filePath");
            let mut depth = 0i32;
            for part in path.split('/') {
                match part {
                    "" | "." => {}
                    ".." => depth -= 1,
                    _ => depth += 1,
                }
                if depth < 0 {
                    break;
                }
            }
            if depth <= 0 {
                return bad(format!("Invalid file mount path \"{path}\""));
            }
        }
        "volume" => {
            let name = text(row, "volumeName");
            if !is_docker_name(name) {
                return bad(format!("Invalid volume name \"{name}\""));
            }
        }
        _ => {}
    }
    Ok(())
}

async fn taken(app: &App, names: &[String]) -> AppResult<HashSet<String>> {
    let union = KINDS
        .iter()
        .map(|(kind, _)| format!(r#"select "appName" from "{kind}""#))
        .collect::<Vec<_>>()
        .join(" union all ");
    let found: Vec<String> = sqlx::query_scalar(AssertSqlSafe(format!(
        r#"select "appName" from ({union} union all select "appName" from preview_deployments) n
           where "appName" = any($1)"#
    )))
    .bind(names)
    .fetch_all(&app.pool)
    .await?;
    Ok(found.into_iter().collect())
}

async fn used_ports(app: &App, server: Option<&str>) -> AppResult<HashSet<i64>> {
    let mut query =
        r#"select p."publishedPort"::bigint from port p join application a using ("applicationId")
        where a."serverId" is not distinct from $1"#
            .to_string();
    for (kind, _) in KINDS {
        let columns: &[&str] = match kind {
            "application" | "compose" => &[],
            "libsql" => &DB_PORTS,
            _ => &DB_PORTS[..1],
        };
        for column in columns {
            query.push_str(&format!(
                r#" union select "{column}"::bigint from "{kind}" where "serverId" is not distinct from $1 and "{column}" is not null"#
            ));
        }
    }
    let ports: Vec<i64> = sqlx::query_scalar(AssertSqlSafe(query))
        .bind(server)
        .fetch_all(&app.pool)
        .await?;
    Ok(ports.into_iter().collect())
}

async fn import(
    app: &App,
    actor: &Actor,
    mut payload: Value,
    server: Option<String>,
) -> AppResult<Value> {
    let mut warnings: Vec<String> = list(&payload["warnings"])
        .iter()
        .filter_map(|w| w.as_str().map(str::to_string))
        .collect();
    let old: Vec<String> = list(&payload["services"])
        .iter()
        .map(|s| text(s, "appName").to_string())
        .collect();
    // Backups are stored under the app name, so a name that is free is kept.
    let taken = taken(app, &old).await?;
    let mut names = HashMap::new();
    for service in list(&payload["services"]) {
        let name = text(service, "appName");
        let new = match taken.contains(name) {
            true => {
                let new = new_app_name(name);
                warnings.push(format!(
                    "App name {name} already exists on this instance. \"{}\" was imported as {new}, so its backups are stored under a new folder.",
                    text(service, "name")
                ));
                new
            }
            false => name.to_string(),
        };
        names.insert(name.to_string(), new);
    }
    let rewrite = |row: &mut Value| {
        for field in VARIABLES {
            if let Some(value) = row[field].as_str() {
                row[field] = replace_app_names(value, &names).into();
            }
        }
    };
    let name = text(&payload["project"], "name").to_string();
    let exists: bool = sqlx::query_scalar(
        r#"select exists (select 1 from project where "organizationId" = $1 and name = $2)"#,
    )
    .bind(&actor.org_id)
    .bind(&name)
    .fetch_one(&app.pool)
    .await?;
    let name = if exists {
        format!("imported-{name}")
    } else {
        name
    };
    let mut ports = used_ports(app, server.as_deref()).await?;
    let mut routes: HashSet<String> =
        sqlx::query_scalar::<_, String>(r#"select host || coalesce(path, '/') from domain"#)
            .fetch_all(&app.pool)
            .await?
            .into_iter()
            .collect();

    let mut columns = Columns(HashMap::new());
    let mut tx = app.pool.begin().await?;
    let project = random(21);
    rewrite(&mut payload["project"]);
    columns
        .insert(
            &mut tx,
            "project",
            &payload["project"],
            vec![
                ("projectId", project.as_str().into()),
                ("name", name.as_str().into()),
                ("organizationId", actor.org_id.as_str().into()),
                ("createdAt", now_iso().into()),
            ],
        )
        .await?;
    for tag in list(&payload["tags"]) {
        let found: Option<String> = sqlx::query_scalar(
            r#"select "tagId" from tag where "organizationId" = $1 and name = $2"#,
        )
        .bind(&actor.org_id)
        .bind(text(tag, "name"))
        .fetch_optional(&mut *tx)
        .await?;
        let id = match found {
            Some(id) => id,
            None => {
                let id = random(21);
                columns
                    .insert(
                        &mut tx,
                        "tag",
                        tag,
                        vec![
                            ("tagId", id.as_str().into()),
                            ("organizationId", actor.org_id.as_str().into()),
                            ("createdAt", now_iso().into()),
                        ],
                    )
                    .await?;
                id
            }
        };
        sqlx::query(
            r#"insert into project_tag (id, "projectId", "tagId") values ($1, $2, $3)
               on conflict do nothing"#,
        )
        .bind(random(21))
        .bind(&project)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }

    let mut environments = HashMap::new();
    let has_default = list(&payload["environments"])
        .iter()
        .any(|e| e["isDefault"] == true);
    let mut default_given = false;
    for (index, row) in list(&payload["environments"])
        .to_vec()
        .iter_mut()
        .enumerate()
    {
        let id = random(21);
        let default = !default_given && (row["isDefault"] == true || (!has_default && index == 0));
        default_given |= default;
        environments.insert(text(row, "environmentId").to_string(), id.clone());
        rewrite(row);
        columns
            .insert(
                &mut tx,
                "environment",
                row,
                vec![
                    ("environmentId", id.into()),
                    ("projectId", project.as_str().into()),
                    ("isDefault", default.into()),
                    ("createdAt", now_iso().into()),
                ],
            )
            .await?;
    }

    let mut created = Vec::new();
    for service in list(&payload["services"]).to_vec().iter_mut() {
        let Some(environment) = environments.get(text(service, "environmentId")) else {
            continue;
        };
        let (kind, children) = *KINDS
            .iter()
            .find(|k| k.0 == text(service, "kind"))
            .expect("checked");
        let label = text(service, "name").to_string();
        let app_name = names[text(service, "appName")].clone();
        rewrite(service);
        if kind != "compose" && service["previewForwardAuthEnabled"] == true {
            warnings.push(format!(
                "Preview deployments of \"{label}\" used forward auth and were imported disabled. Set up forward auth on this server before enabling them."
            ));
            service["previewForwardAuthEnabled"] = false.into();
            service["isPreviewDeploymentsActive"] = false.into();
        }
        if kind != "application" && kind != "compose" {
            for field in DB_PORTS {
                let Some(port) = service[field].as_i64() else {
                    continue;
                };
                if !(1..65536).contains(&port) {
                    return bad(INVALID);
                }
                if !ports.insert(port) {
                    warnings.push(format!(
                        "Port {port} is already published on the target server, so it was removed from \"{label}\"."
                    ));
                    service[field] = Value::Null;
                }
            }
        }
        let id = random(21);
        let key = format!("{kind}Id");
        let status = match kind {
            "compose" => "composeStatus",
            _ => "applicationStatus",
        };
        columns
            .insert(
                &mut tx,
                kind,
                service,
                vec![
                    (key.as_str(), id.as_str().into()),
                    ("appName", app_name.as_str().into()),
                    ("environmentId", environment.as_str().into()),
                    ("serverId", server.clone().into()),
                    (status, "idle".into()),
                    ("refreshToken", random(21).into()),
                    ("createdAt", now_iso().into()),
                ],
            )
            .await?;
        let mut routed = false;
        for child in children {
            let (_, table, child_key) = *CHILDREN.iter().find(|c| c.0 == *child).expect("known");
            for mut row in list(&service[*child]).to_vec() {
                let mut own: Vec<(&str, Value)> = vec![
                    (child_key, random(21).into()),
                    (key.as_str(), id.as_str().into()),
                    ("createdAt", now_iso().into()),
                ];
                // The row may belong to nothing but this service.
                for other in [
                    "applicationId",
                    "composeId",
                    "postgresId",
                    "mysqlId",
                    "mariadbId",
                    "mongoId",
                    "redisId",
                    "libsqlId",
                    "previewDeploymentId",
                    "uniqueConfigKey",
                ] {
                    row.as_object_mut().expect("checked").remove(other);
                }
                match table {
                    "domain" => {
                        row["host"] = replace_app_names(text(&row, "host"), &names).into();
                        let host = check_domain(&row)?;
                        let route = format!("{host}{}", row["path"].as_str().unwrap_or("/"));
                        let conflict = !routes.insert(route);
                        let off = row["enabled"] == false;
                        if conflict && !off {
                            warnings.push(format!(
                                "Domain {host} is already used on this instance, so it was imported disabled on \"{label}\"."
                            ));
                        }
                        let forward_auth = row["forwardAuthEnabled"] == true;
                        if forward_auth && !off {
                            warnings.push(format!(
                                "Domain {host} on \"{label}\" used forward auth and was imported disabled. Set up forward auth on this server before enabling it."
                            ));
                        }
                        if for_source_ip(&host) {
                            warnings.push(format!(
                                "Domain {host} on \"{label}\" was generated for the source server's IP. Generate a new one."
                            ));
                        }
                        own.push(("host", host.into()));
                        own.push(("forwardAuthEnabled", false.into()));
                        if conflict || forward_auth {
                            own.push(("enabled", false.into()));
                        }
                        routed = true;
                    }
                    "mount" => {
                        if let Some(volume) = row["volumeName"].as_str() {
                            row["volumeName"] = replace_app_names(volume, &names).into();
                        }
                        check_mount(&row)?;
                        if row["type"] == "volume" && !text(&row, "volumeName").contains(&app_name)
                        {
                            warnings.push(format!(
                                "Volume \"{}\" on \"{label}\" keeps its name. If a volume with that name already exists on the target server, it will be shared.",
                                text(&row, "volumeName")
                            ));
                        }
                    }
                    "port" => {
                        let port = row["publishedPort"].as_i64().unwrap_or(0);
                        let target = row["targetPort"].as_i64().unwrap_or(0);
                        if !(1..65536).contains(&port) || !(1..65536).contains(&target) {
                            return bad(INVALID);
                        }
                        if !ports.insert(port) {
                            warnings.push(format!(
                                "Port {port} is already published on the target server, so it was not added to \"{label}\"."
                            ));
                            continue;
                        }
                    }
                    "redirect" => routed = true,
                    "security" => routed = true,
                    _ => {}
                }
                columns.insert(&mut tx, table, &row, own).await?;
            }
        }
        created.push((kind, id, routed));
    }
    tx.commit().await?;

    actor.created(app, Created::Project, &project).await?;
    for id in environments.values() {
        actor.created(app, Created::Environment, id).await?;
    }
    for (kind, id, routed) in created {
        actor.created(app, Created::Service, &id).await?;
        // The routes of Compose services are written with their deployment.
        if kind == "application" && routed {
            let written = async {
                let s = swarm::load(app, actor, "application", &id).await?;
                let tx = app.pool.begin().await?;
                domains::publish(app, actor, &s, tx).await
            };
            if let Err(e) = written.await {
                tracing::warn!("routes of imported application {id}: {e:?}");
                warnings.push("Could not write the Traefik configuration. Save a domain of the service to write it again.".into());
            }
        }
    }
    Ok(json!({"projectId": project, "projectName": name, "warnings": format_warnings(warnings)}))
}

/// A sslip.io or traefik.me name that carries the address of a server.
fn for_source_ip(host: &str) -> bool {
    let Some(rest) = host
        .strip_suffix(".sslip.io")
        .or_else(|| host.strip_suffix(".traefik.me"))
    else {
        return false;
    };
    let parts: Vec<&str> = rest.rsplitn(5, '-').collect();
    parts.len() == 5 && parts[..4].iter().all(|p| p.parse::<u8>().is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_sealed_file_opens_only_with_its_passphrase() {
        let payload = json!({"project": {"name": "P"}, "tags": [], "environments": [],
            "services": [], "warnings": []});
        let file = seal(
            &payload.to_string(),
            "correct horse battery".into(),
            "P",
            "2026-01-02T00:00:00Z",
        )
        .await
        .unwrap();
        let (at, read_back) = read(file.clone(), "correct horse battery".into())
            .await
            .unwrap();
        assert_eq!(
            (at.as_str(), &read_back),
            ("2026-01-02T00:00:00Z", &payload)
        );
        assert!(
            read(file.clone(), "wrong horse battery".into())
                .await
                .is_err()
        );
        let newer = file.replace("\"formatVersion\":1", "\"formatVersion\":2");
        assert!(read(newer, "correct horse battery".into()).await.is_err());
    }

    #[test]
    fn hostile_content_is_refused() {
        let of = |app_name: &str| {
            json!({"project": {"name": "P"}, "tags": [], "environments": [], "warnings": [],
                "services": [{"kind": "redis", "name": "R", "appName": app_name}]})
        };
        assert!(check(&of("redis-abc")).is_ok());
        for name in ["..", "-v", "a/b", "a b", "a;rm", ""] {
            assert!(check(&of(name)).is_err(), "{name}");
        }
        for path in ["../x", "a/../../x", "", "."] {
            assert!(
                check_mount(&json!({"type": "file", "filePath": path})).is_err(),
                "{path}"
            );
        }
        assert!(check_mount(&json!({"type": "file", "filePath": "/conf/a.ini"})).is_ok());
    }

    #[test]
    fn app_names_are_replaced_as_words() {
        let names = HashMap::from([("app-x".to_string(), "app-y".to_string())]);
        assert_eq!(
            replace_app_names("HOST=app-x:5432\nOTHER=myapp-x\nURL=db://u@app-x/d", &names),
            "HOST=app-y:5432\nOTHER=myapp-x\nURL=db://u@app-y/d"
        );
        assert!(new_app_name("app-x").starts_with("app-"));
        assert_eq!(
            filename("My Project!", "2026-01-02T0"),
            "my-project-2026-01-02.dokploy"
        );
        assert!(for_source_ip("app-10-0-0-1.sslip.io") && !for_source_ip("app.example.com"));
    }

    #[test]
    fn warnings_are_formatted_as_clean_notes() {
        let cleaned = format_warnings([
            "\"web\" uses a registry; select it again after importing.".into(),
            "\"a; b\" uses an SSH key; select it again after importing.".into(),
            "\"web\" uses a registry; select it again after importing.".into(),
            "First note.; Second note.".into(),
            "   ".into(),
        ]);
        assert_eq!(
            cleaned,
            vec![
                "\"web\" uses a registry. Select it again after importing.",
                "\"a; b\" uses an SSH key. Select it again after importing.",
                "First note. Second note.",
            ]
        );
        let shown = preview(
            "2026-01-02T00:00:00Z",
            &json!({
                "project": {"name": "P"},
                "environments": [],
                "services": [],
                "warnings": ["Servers are not transferred; services are created without them."],
            }),
        );
        assert_eq!(
            shown["warnings"],
            json!(["Servers are not transferred. Services are created without them."])
        );
    }
}
