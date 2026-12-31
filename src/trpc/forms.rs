//! Fields that the forms of the interface send and the public API has no place for.

use serde_json::{Map, Value, json};

use super::shape::SERVICES;
use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::{App, crypto, swarm};

/// Stores or drops such fields, so that what stays can go to the public API.
pub async fn adapt(
    app: &App,
    actor: &Actor,
    name: &str,
    area: &str,
    input: &mut Map<String, Value>,
) -> AppResult<()> {
    let table = SERVICES.iter().map(|(_, t, _)| t.name).find(|t| *t == area);
    let action = name.split_once('.').map_or("", |(_, action)| action);
    match (area, action) {
        ("application", "update") => {
            let Some(registry) = input.remove("buildRegistryId") else {
                return Ok(());
            };
            let registry = registry.as_str().filter(|r| !r.is_empty() && *r != "none");
            let id = owned(app, actor, name, "application", input).await?;
            if let Some(registry) = registry {
                let known: bool = sqlx::query_scalar(
                    r#"select exists (select 1 from registry where "registryId" = $1 and "organizationId" = $2)"#,
                )
                .bind(registry)
                .bind(&actor.org_id)
                .fetch_one(&app.pool)
                .await?;
                if !known {
                    return bad("Choose one of this organization's registries.");
                }
            }
            swarm::update(
                app,
                "application",
                &id,
                &json!({"buildRegistryId": registry}),
            )
            .await?;
        }
        (_, "update") if table.is_some_and(|t| t != "compose") => {
            let Some(replicas) = input.remove("replicas") else {
                return Ok(());
            };
            let Some(replicas) = replicas.as_u64().filter(|n| *n <= 1000) else {
                return bad("Enter a number of replicas from 0 to 1000.");
            };
            let table = table.unwrap_or_default();
            let id = owned(app, actor, name, table, input).await?;
            swarm::update(app, table, &id, &json!({"replicas": replicas})).await?;
        }
        ("user", "remove") => {
            if let Some(user) = input.remove("userId") {
                let member: Option<String> = sqlx::query_scalar(
                    r#"select id from member where user_id = $1 and organization_id = $2"#,
                )
                .bind(user.as_str().unwrap_or(""))
                .bind(&actor.org_id)
                .fetch_optional(&app.pool)
                .await?;
                input.insert("memberId".into(), member.ok_or(AppError::NotFound)?.into());
            }
        }
        ("libsql", "create") => {
            if input
                .remove("sqldNode")
                .is_some_and(|node| node == "primary")
            {
                input.remove("sqldPrimaryUrl");
            }
        }
        // The state belongs to the server.
        ("compose", "update") => {
            input.remove("composeStatus");
        }
        ("domain", "create") => {
            input.remove("domainType");
        }
        // A domain stays with its service; the edit form names it all the same.
        ("domain", "update") => {
            for field in ["domainType", "applicationId", "composeId"] {
                input.remove(field);
            }
        }
        ("port" | "security" | "redirects", "update") => {
            input.remove("applicationId");
        }
        ("mounts", "update") => {
            let Some(expected) = input.remove("expectedContent").filter(|v| v.is_string()) else {
                return Ok(());
            };
            let current: Option<Option<String>> =
                sqlx::query_scalar(r#"select content from mount where "mountId" = $1"#)
                    .bind(input.get("mountId").and_then(Value::as_str))
                    .fetch_optional(&app.pool)
                    .await?;
            if current
                .flatten()
                .is_some_and(|current| expected != current.as_str())
            {
                return bad("This file was changed in the meantime. Open it again before saving.");
            }
        }
        _ => {}
    }
    Ok(())
}

/// Dokploy only saves the variables of a database; they apply with its next deployment.
pub async fn save_database_environment(
    app: &App,
    actor: &Actor,
    name: &str,
    area: &str,
    input: &Map<String, Value>,
) -> AppResult<Value> {
    let table = SERVICES
        .iter()
        .map(|(_, t, _)| t.name)
        .find(|t| *t == area)
        .ok_or(AppError::NotFound)?;
    let id = owned(app, actor, name, table, input).await?;
    let env = input.get("env").and_then(Value::as_str).unwrap_or("");
    let env = env.replace('\r', "");
    swarm::load(app, actor, table, &id).await?.check(&env)?;
    swarm::update(app, table, &id, &json!({"env": crypto::encrypt(&env)})).await?;
    Ok(true.into())
}

/// The id of the service the form is about, once the caller may change it.
async fn owned(
    app: &App,
    actor: &Actor,
    name: &str,
    table: &'static str,
    input: &Map<String, Value>,
) -> AppResult<String> {
    let key = format!("{table}Id");
    let id = input.get(&key).and_then(Value::as_str).unwrap_or("");
    swarm::load(app, actor, table, id).await?;
    api::allow(actor, name, id, &Input::new(input.clone()))?;
    Ok(id.into())
}
