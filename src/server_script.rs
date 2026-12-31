//! A server's own setup script, which its preparation runs instead of the usual one.

use serde_json::{Map, Value};
use sqlx::Row;

use crate::App;
use crate::access::Actor;
use crate::error::{AppError, AppResult, bad};
use crate::setup::prepare_script;

const LONGEST: usize = 100_000;
const SETTINGS: [&str; 6] = [
    "name",
    "ipAddress",
    "port",
    "username",
    "sshKeyId",
    "serverType",
];

/// Stores the script that `server.update` carries. The answer is what else there is to change.
pub async fn update(
    app: &App,
    actor: &Actor,
    mut input: Map<String, Value>,
) -> AppResult<Option<Map<String, Value>>> {
    let script = match input.remove("command") {
        None | Some(Value::Null) => return Ok(Some(input)),
        Some(Value::String(script)) => script,
        Some(_) => return bad("The setup script must be text."),
    };
    if !actor.is_admin() {
        return Err(AppError::Forbidden(
            "Only owners and admins can change the setup script of a server.",
        ));
    }
    if script.len() > LONGEST || script.contains('\0') {
        return bad("The setup script is too long or is not text.");
    }
    let id = input
        .get("serverId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let row = sqlx::query(
        r#"update server set command = $3 where "serverId" = $1 and "organizationId" = $2
           returning jsonb_build_object('name', name, 'ipAddress', "ipAddress", 'port', port,
             'username', username, 'sshKeyId', "sshKeyId", 'serverType', "serverType")"#,
    )
    .bind(&id)
    .bind(&actor.org_id)
    .bind(stored(&script, &prepare_script()))
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let current: Value = row.get(0);
    if !changes(&input, &current) {
        return Ok(None);
    }
    input.retain(|name, _| name == "serverId" || SETTINGS.contains(&name.as_str()));
    Ok(Some(input))
}

/// The script that prepares this server.
pub async fn of(app: &App, id: &str) -> AppResult<String> {
    let own: Option<String> =
        sqlx::query_scalar(r#"select command from server where "serverId" = $1"#)
            .bind(id)
            .fetch_optional(&app.pool)
            .await?;
    Ok(own.filter(|s| !s.is_empty()).unwrap_or_else(prepare_script))
}

/// The dialog is filled with the usual script, and saving that unchanged must not keep a copy that
/// later versions would not update.
fn stored(script: &str, usual: &str) -> String {
    let script = script.replace("\r\n", "\n");
    match script.trim() == usual.trim() {
        true => String::new(),
        false => script,
    }
}

/// The dialog sends the whole server back, so most fields only repeat what is there.
fn changes(input: &Map<String, Value>, current: &Value) -> bool {
    SETTINGS.iter().any(|name| {
        input
            .get(*name)
            .is_some_and(|new| !new.is_null() && *new != current[*name])
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn keeps_only_a_changed_script() {
        assert_eq!(stored("a\r\nb\r\n", "a\nb\n"), "");
        assert_eq!(stored("", "a"), "");
        assert_eq!(stored("echo 1\r\necho 2", "a"), "echo 1\necho 2");
    }

    #[test]
    fn sees_other_changes() {
        let current = json!({"name": "a", "port": 22});
        let same = json!({"name": "a", "port": 22, "createdAt": "x", "description": null});
        assert!(!changes(same.as_object().unwrap(), &current));
        let other = json!({"port": 2222});
        assert!(changes(other.as_object().unwrap(), &current));
    }
}
