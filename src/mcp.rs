//! A Model Context Protocol server, through which AI clients use the public API.
//!
//! It answers each message on its own, without sessions or streams, which the protocol allows.

use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Json, body::Bytes};
use serde_json::{Map, Value, json};

use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppResult, bad};
use crate::{App, jobs, update};

const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LONGEST_ANSWER: usize = 100_000;
const REDACTED: &str = "[hidden]";
const SEARCH: &str = "search-operations";
const CALL: &str = "call-operation";

const GUIDE: &str = "OpenDeploy runs applications, Compose files and databases on servers. Start with project-all to find ids. \
Deployments return before they end: follow them with deployment-allByType. \
The other tools are only the most common operations. search-operations finds all others, and call-operation runs them. \
Passwords, keys and the values of variables are hidden in answers.";

/// The operations that get a tool of their own. Listing all of them would fill the memory of a model.
const COMMON: &[&str] = &[
    "project.all",
    "project.one",
    "project.create",
    "environment.create",
    "server.all",
    "application.create",
    "application.one",
    "application.update",
    "application.saveGithubProvider",
    "application.saveGitProvider",
    "application.saveDockerProvider",
    "application.saveBuildType",
    "application.deploy",
    "application.redeploy",
    "application.start",
    "application.stop",
    "application.readLogs",
    "compose.create",
    "compose.one",
    "compose.update",
    "compose.deploy",
    "compose.stop",
    "compose.templates",
    "compose.deployTemplate",
    "postgres.create",
    "postgres.one",
    "postgres.deploy",
    "mysql.create",
    "mysql.one",
    "mysql.deploy",
    "redis.create",
    "redis.one",
    "redis.deploy",
    "domain.create",
    "domain.byApplicationId",
    "domain.byComposeId",
    "domain.delete",
    "deployment.allByType",
    "docker.getContainers",
    "server.getServerMetrics",
];

/// Fields whose values never reach a model.
const SECRET: [&str; 14] = [
    "password", "secret", "token", "privatekey", "apikey", "accesskey", "clientsecret", "webhooksecret",
    "encryptionkey", "backupcodes", "env", "buildargs", "buildsecrets", "connectionstring",
];

fn is_secret(name: &str) -> bool {
    let name = name.to_lowercase().replace(['_', '-'], "");
    SECRET.iter().any(|s| match *s {
        "env" | "buildargs" => name == *s || name == format!("preview{s}"),
        s => name.ends_with(s),
    })
}

/// Variables keep their names, so that a model knows which ones are set.
fn hide(name: &str, text: &str) -> String {
    let lower = name.to_lowercase();
    if !lower.ends_with("env") && !lower.contains("build") {
        return REDACTED.into();
    }
    let line = |l: &str| match l.split_once('=') {
        Some((key, _)) if !l.trim_start().starts_with('#') => format!("{key}={REDACTED}"),
        _ if l.trim().is_empty() => String::new(),
        _ => REDACTED.into(),
    };
    text.lines().map(line).collect::<Vec<_>>().join("\n")
}

pub fn redact(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (name, value) in map {
                match value {
                    Value::String(text) if !text.is_empty() && is_secret(name) => {
                        *text = hide(name, text);
                    }
                    other => redact(other),
                }
            }
        }
        Value::Array(list) => list.iter_mut().for_each(redact),
        _ => {}
    }
}

fn is_destructive(name: &str) -> bool {
    let action = name.split_once('.').map_or("", |(_, action)| action).to_lowercase();
    ["delete", "remove", "stop", "clean", "kill", "restore", "prune", "drop"]
        .iter()
        .any(|word| action.contains(word))
}

fn tool(name: &str, reads: bool, text: &str, fields: &[(String, bool)]) -> Value {
    let kind = |field: &str| match field.ends_with("Id") || matches!(field, "name" | "description") {
        true => json!({"type": "string"}),
        false => json!({}),
    };
    let properties: Map<String, Value> =
        fields.iter().map(|(f, _)| (f.clone(), kind(f))).collect();
    let required: Vec<&String> = fields.iter().filter(|(_, r)| *r).map(|(f, _)| f).collect();
    json!({
        "name": name.replace('.', "-"), "description": text,
        "inputSchema": {"type": "object", "properties": properties, "required": required, "additionalProperties": false},
        "annotations": {"readOnlyHint": reads, "destructiveHint": !reads && is_destructive(name)},
    })
}

fn tools() -> Value {
    let mut tools: Vec<Value> = COMMON
        .iter()
        .filter_map(|name| {
            let (reads, text, fields) = api::describe(name)?;
            Some(tool(name, reads, text, &fields))
        })
        .collect();
    let field = |name: &str| (name.to_string(), true);
    tools.push(tool(
        SEARCH,
        true,
        "Find operations by words in their name or description, with their fields",
        &[field("query")],
    ));
    let mut call = tool(
        CALL,
        false,
        "Run any operation that search-operations found, for example redis.stop",
        &[field("name"), field("input")],
    );
    call["inputSchema"]["properties"]["input"] = json!({"type": "object"});
    call["annotations"]["destructiveHint"] = true.into();
    tools.push(call);
    tools.into()
}

fn search(query: &str) -> Value {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
    let mut found = api::names();
    found.retain(|(name, text)| {
        let all = format!("{name} {text}").to_lowercase();
        words.iter().all(|w| all.contains(w))
    });
    found
        .iter()
        .take(40)
        .filter_map(|(name, _)| {
            let (reads, text, fields) = api::describe(name)?;
            let part = |needed: bool| -> Vec<&String> {
                fields.iter().filter(|(_, r)| *r == needed).map(|(f, _)| f).collect()
            };
            Some(json!({"name": name, "description": text, "readOnly": reads, "required": part(true), "optional": part(false)}))
        })
        .collect()
}

async fn use_tool(app: &App, actor: Actor, params: &Value) -> AppResult<Value> {
    let name = params["name"].as_str().unwrap_or("");
    let given = params["arguments"].as_object().cloned().unwrap_or_default();
    let (name, input) = match name {
        SEARCH => return Ok(search(given.get("query").and_then(Value::as_str).unwrap_or(""))),
        CALL => (
            given.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
            given.get("input").and_then(Value::as_object).cloned().unwrap_or_default(),
        ),
        name => (name.replacen('-', ".", 1), given),
    };
    // Changes made with hidden values would overwrite the real ones.
    if json!(input).to_string().contains(REDACTED) {
        return bad(format!("Replace every {REDACTED} by the real value, or leave the field out."));
    }
    let mut answer = api::call(app.clone(), actor, &name, Input::new(input), None).await?;
    redact(&mut answer);
    Ok(answer)
}

fn result(id: &Value, result: Value) -> Response {
    Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
}

fn error(id: &Value, code: i32, message: &str) -> Response {
    Json(json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})).into_response()
}

pub async fn is_on(app: &App) -> AppResult<bool> {
    let on: Option<bool> = sqlx::query_scalar(r#"select "mcpEnabled" from "webServerSettings" limit 1"#)
        .fetch_optional(&app.pool)
        .await?;
    Ok(on.unwrap_or(false))
}

pub async fn turn(app: &App, on: bool) -> AppResult<()> {
    sqlx::query(r#"update "webServerSettings" set "mcpEnabled" = $1"#)
        .bind(on)
        .execute(&app.pool)
        .await?;
    Ok(())
}

pub async fn handle(State(app): State<App>, mut headers: HeaderMap, body: Bytes) -> Response {
    match is_on(&app).await {
        Ok(true) => {}
        Ok(false) => return (StatusCode::NOT_FOUND, "MCP is turned off in the profile settings.").into_response(),
        Err(e) => return api::refusal(e),
    }
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok()?.strip_prefix("Bearer ").map(str::to_string));
    if let Some(key) = bearer.and_then(|k| HeaderValue::from_str(k.trim()).ok())
        && !headers.contains_key("x-api-key")
    {
        headers.insert("x-api-key", key);
    }
    let actor = match api::actor(&app, &headers).await {
        Ok(actor) => actor,
        Err(answer) => return answer,
    };
    let Ok(message) = serde_json::from_slice::<Value>(&body) else {
        return error(&Value::Null, -32700, "The body is not valid JSON.");
    };
    let id = &message["id"];
    let Some(method) = message["method"].as_str() else {
        return error(id, -32600, "The message has no method.");
    };
    if id.is_null() {
        return StatusCode::ACCEPTED.into_response();
    }
    let params = &message["params"];
    match method {
        "initialize" => {
            let asked = params["protocolVersion"].as_str().unwrap_or("");
            let version = VERSIONS.iter().find(|v| **v == asked).unwrap_or(&VERSIONS[0]);
            result(id, json!({
                "protocolVersion": version, "capabilities": {"tools": {}}, "instructions": GUIDE,
                "serverInfo": {"name": "opendeploy", "title": "OpenDeploy", "version": update::VERSION},
            }))
        }
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({"tools": tools()})),
        "tools/call" => {
            let (text, failed) = match use_tool(&app, actor, params).await {
                Ok(answer) => (serde_json::to_string(&answer).unwrap_or_default(), false),
                Err(e) => (jobs::describe(e), true),
            };
            let mut short: String = text.chars().take(LONGEST_ANSWER).collect();
            if short.len() < text.len() {
                short += "\n[The rest was cut off. Ask for less.]";
            }
            result(id, json!({"content": [{"type": "text", "text": short}], "isError": failed}))
        }
        _ => error(id, -32601, "This method is not supported."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_common_operation_exists() {
        for name in COMMON {
            assert!(api::describe(name).is_some(), "{name}");
        }
    }

    #[test]
    fn secrets_are_hidden() {
        let mut row = json!({
            "name": "web", "env": "A=1\nB=2=3", "databasePassword": "x", "refreshToken": "abc", "envVars": 1,
            "list": [{"privateKey": "k", "environmentId": "e1", "password": ""}],
        });
        redact(&mut row);
        assert_eq!(row, json!({
            "name": "web", "env": "A=[hidden]\nB=[hidden]", "databasePassword": "[hidden]", "refreshToken": "[hidden]",
            "envVars": 1, "list": [{"privateKey": "[hidden]", "environmentId": "e1", "password": ""}],
        }));
    }

    #[test]
    fn operations_are_found_by_words() {
        let found = search("redis stop");
        assert!(found.as_array().unwrap().iter().any(|o| o["name"] == "redis.stop"));
        assert!(is_destructive("redis.stop") && !is_destructive("redis.create"));
    }
}
