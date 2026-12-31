//! The backup file pickers and the restore dialogs, which name a file and a storage, not a backup.

use axum::Form;
use axum::extract::State;
use serde_json::{Map, Value, json};

use super::shape::SERVICES;
use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::{AppError, AppResult, bad};
use crate::{App, backups, self_backup, servers, storage, volumes};

/// The entries of one folder of a storage, as `rclone lsjson` names them.
pub async fn list(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Value> {
    let id = i.text("destinationId");
    api::allow(actor, name, &id, i)?;
    let storage = storage::load(app, actor, &id).await?;
    let server = match i.text("serverId") {
        id if id.is_empty() => "local".to_string(),
        id => id,
    };
    let (_, target) = servers::open(app, actor, &server).await?;
    let search = i.text("search");
    let (folder, term) = match search.rsplit_once('/') {
        Some((folder, term)) => (folder.trim_start_matches('/'), term),
        None => ("", search.as_str()),
    };
    if !folder.is_empty() && !storage::is_key(folder) {
        return bad("The folder is not valid.");
    }
    let prefix = match folder {
        "" => String::new(),
        folder => format!("{folder}/"),
    };
    let term = term.to_lowercase();
    let found = storage::entries(&target, &storage, folder, "").await?;
    Ok(found
        .into_iter()
        .filter_map(|mut entry| {
            let path = format!("{prefix}{}", entry["Path"].as_str()?);
            entry["Path"] = path.as_str().into();
            path.to_lowercase().contains(&term).then_some(entry)
        })
        .take(100)
        .collect())
}

/// The files that one backup has written, newest first.
pub async fn stored(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Value> {
    let id = i.text("backupId");
    api::allow(actor, name, &id, i)?;
    Ok(backups::entries(app, actor, &id).await?.into())
}

fn job(url: &str) -> Value {
    json!({"jobId": url.rsplit('/').next().unwrap_or("")})
}

fn form<T: serde::de::DeserializeOwned>(value: Value) -> AppResult<Form<T>> {
    serde_json::from_value(value)
        .map(Form)
        .map_err(|_| AppError::BadRequest("The restore is missing a field.".into()))
}

fn service_table(name: &str) -> AppResult<&'static str> {
    SERVICES
        .iter()
        .map(|(_, t, _)| t.name)
        .find(|t| *t == name)
        .ok_or_else(|| AppError::BadRequest("This kind of service cannot be restored.".into()))
}

pub async fn database(
    app: &App,
    actor: &Actor,
    name: &str,
    input: Map<String, Value>,
) -> AppResult<Value> {
    let i = Input::new(input);
    let file = i.text("backupFile");
    let destination = i.text("destinationId");
    if i.text("databaseType") == "web-server" {
        let typed = json!({"storage": destination, "other": file});
        let to = self_backup::restore(State(app.clone()), actor.clone(), form(typed)?).await?;
        return Ok(job(to.location()));
    }
    let id = i.text("databaseId");
    api::allow(actor, name, &id, &i)?;
    let compose = i.text("backupType") == "compose";
    let engine = i.text("databaseType");
    let table = service_table(if compose { "compose" } else { &engine })?;
    let metadata = i.object("metadata");
    let row = json!({"databaseType": engine, "serviceName": metadata["serviceName"], "metadata": metadata});
    let url = backups::restore_file(
        app,
        actor,
        (table, &id),
        &row,
        &destination,
        &file,
        &i.text("databaseName"),
    )
    .await?;
    Ok(job(&url))
}

pub async fn volume(
    app: &App,
    actor: &Actor,
    name: &str,
    input: Map<String, Value>,
) -> AppResult<Value> {
    let i = Input::new(input);
    let id = i.text("id");
    api::allow(actor, name, &id, &i)?;
    let url = volumes::restore_file(
        app,
        actor,
        (service_table(&i.text("serviceType"))?, &id),
        &i.text("volumeName"),
        &i.text("destinationId"),
        &i.text("backupFileName"),
    )
    .await?;
    Ok(job(&url))
}
