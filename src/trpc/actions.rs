//! Operations of the interface that are one of the server's own under another name or input.

use anyhow::Context;
use russh::keys::ssh_key::{Algorithm, LineEnding, PrivateKey};
use serde_json::{Value, json};

use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::{App, previews, swarm};

async fn public(app: &App, actor: &Actor, name: &str, input: Value) -> AppResult<Value> {
    let input = Input::new(input.as_object().cloned().unwrap_or_default());
    api::call(app.clone(), actor.clone(), name, input, None).await
}

pub async fn generate_key(actor: &Actor, i: &Input) -> AppResult<Value> {
    api::allow(actor, "sshKey.all", "", i)?;
    let algorithm = match i.text("type").as_str() {
        "" | "rsa" => Algorithm::Rsa { hash: None },
        "ed25519" => Algorithm::Ed25519,
        _ => return bad("type is rsa or ed25519."),
    };
    // Finding the primes of an RSA key takes long enough to hold up other requests.
    let key = tokio::task::spawn_blocking(move || PrivateKey::random(&mut rand::rng(), algorithm))
        .await
        .context("could not generate a key")?
        .context("could not generate a key")?;
    let private = key
        .to_openssh(LineEnding::LF)
        .context("could not encode the key")?;
    let public = key
        .public_key()
        .to_openssh()
        .context("could not encode the key")?;
    Ok(json!({"privateKey": private.to_string(), "publicKey": public}))
}

/// A version to go back to is a finished deployment, so its id serves as the id of the rollback.
pub async fn rollback(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let id = i.text("rollbackId");
    let application: String = sqlx::query_scalar(
        r#"select d."applicationId" from deployment d
           join application a on a."applicationId" = d."applicationId"
           join environment e on e."environmentId" = a."environmentId"
           join project p on p."projectId" = e."projectId"
           where d."deploymentId" = $1 and p."organizationId" = $2"#,
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let input = json!({"applicationId": application, "deploymentId": id});
    public(app, actor, "application.rollback", input).await
}

pub async fn deploy_preview(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let input = json!({"previewDeploymentId": i.text("previewDeploymentId")});
    public(app, actor, "previewDeployment.redeploy", input).await?;
    Ok(true.into())
}

pub async fn create_preview(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let id = i.text("applicationId");
    api::allow(actor, "application.deploy", &id, i)?;
    let s = swarm::load(app, actor, "application", &id).await?;
    if !i.text("tag").is_empty() {
        return bad("Previews of an image tag are not supported yet.");
    }
    let (preview, url) = previews::of_branch(app, actor, &s, i.text("branch").trim()).await?;
    Ok(json!({"previewDeploymentId": preview, "url": url}))
}

pub async fn fetch_source_type(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let id = i.text("composeId");
    api::allow(actor, "compose.deploy", &id, i)?;
    let s = swarm::load(app, actor, "compose", &id).await?;
    let input = json!({"composeId": id, "type": "fetch"});
    public(app, actor, "compose.loadServices", input).await?;
    Ok(s.text("sourceType").into())
}

/// The files are fetched when they are first listed; the interface only waits for a path.
pub async fn ensure_repository(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let table = match i.text("type").as_str() {
        "application" => "application",
        "compose" => "compose",
        _ => return bad("type is application or compose."),
    };
    let id = i.text("id");
    api::allow(actor, &format!("{table}.deploy"), &id, i)?;
    let s = swarm::load(app, actor, table, &id).await?;
    Ok(s.app_name()?.into())
}

/// The dialog sends the description and both halves of the key, also when it only renames one.
pub async fn save_key(
    app: &App,
    actor: &Actor,
    name: &str,
    mut input: serde_json::Map<String, Value>,
) -> AppResult<Value> {
    let description = input.remove("description");
    let id = input
        .get("sshKeyId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    for field in ["publicKey", "organizationId", "userId"] {
        input.remove(field);
    }
    if name == "sshKey.create" {
        input.remove("sshKeyId");
    } else {
        input.remove("privateKey");
    }
    let mut answer = public(app, actor, name, Value::Object(input)).await?;
    let id = answer["sshKeyId"].as_str().map_or(id, str::to_string);
    if let Some(description) = description {
        let description = description
            .as_str()
            .map(str::trim)
            .filter(|d| !d.is_empty());
        sqlx::query(
            r#"update "ssh-key" set description = $1 where "sshKeyId" = $2 and "organizationId" = $3"#,
        )
        .bind(description)
        .bind(&id)
        .bind(&actor.org_id)
        .execute(&app.pool)
        .await?;
        if let Some(answer) = answer.as_object_mut() {
            answer.insert("description".into(), description.into());
        }
    }
    Ok(answer)
}
