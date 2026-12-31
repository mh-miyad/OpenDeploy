//! Operations of the public API that take a file, as a multipart form instead of JSON.

use std::time::Duration;

use axum::Json;
use axum::extract::{FromRequest, Multipart, Request, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use crate::access::Actor;
use crate::api::{self, Operation, post};
use crate::error::{AppError, AppResult, bad};
use crate::uploads::{self, Received};
use crate::util::in_words;
use crate::{App, files};

pub const OPERATIONS: &[Operation] = &[
    post(
        "application.dropDeployment",
        "/applications/{id}/upload",
        "applicationId! zip! dropBuildPath",
        "Deploy the code in a zip file",
    ),
    post(
        "docker.uploadFileToContainer",
        "/servers/{id}/docker",
        "containerId! file! destinationPath! serverId",
        "Put a file into a container",
    ),
];

/// The field with the file, if an operation takes one.
pub fn file_field(operation: &str) -> Option<&'static str> {
    match operation {
        "application.dropDeployment" => Some("zip"),
        "docker.uploadFileToContainer" => Some("file"),
        _ => None,
    }
}

async fn collect(form: &mut Multipart, field: &str, known: &[&str]) -> AppResult<Received> {
    let received = uploads::collect(form, field).await?;
    let mut names = received.fields.keys();
    if let Some(name) = names.find(|n| !known.contains(&n.as_str())) {
        return bad(format!(
            "OpenDeploy does not know the setting \"{}\" here. (Field: {name})",
            in_words(name)
        ));
    }
    if received.file.is_none() {
        return bad(format!("{field} is required and must be a file."));
    }
    Ok(received)
}

/// A client that is still sending would see a broken connection instead of the message.
async fn read_rest(mut form: Multipart) {
    let rest = async { while let Ok(Some(_)) = form.next_field().await {} };
    let _ = tokio::time::timeout(Duration::from_secs(60), rest).await;
}

async fn answer(result: AppResult<Value>, form: Multipart) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(e) => {
            read_rest(form).await;
            api::refusal(e)
        }
    }
}

/// The same operations for someone who is signed in instead of using a key.
pub async fn receive(app: App, actor: Actor, name: &str, request: Request) -> AppResult<Value> {
    let mut form = Multipart::from_request(request, &app)
        .await
        .map_err(|e| AppError::BadRequest(e.body_text()))?;
    let result = match name {
        "application.dropDeployment" => deploy_form(&app, &actor, &mut form).await,
        "docker.uploadFileToContainer" => container_form(&app, &actor, &mut form).await,
        _ => Err(AppError::NotFound),
    };
    if result.is_err() {
        read_rest(form).await;
    }
    result
}

async fn deploy_form(app: &App, actor: &Actor, form: &mut Multipart) -> AppResult<Value> {
    let known = ["applicationId", "dropBuildPath"];
    let mut form = collect(form, "zip", &known).await?;
    let id = form.fields.remove("applicationId").unwrap_or_default();
    actor.check(false, "/applications/{id}/upload", &id)?;
    let folder = form.fields.remove("dropBuildPath").unwrap_or_default();
    let job = uploads::deploy(app, actor, &id, &folder, form.file).await?;
    Ok(api::job(Some(job)))
}

async fn container_form(app: &App, actor: &Actor, form: &mut Multipart) -> AppResult<Value> {
    let known = ["containerId", "destinationPath", "serverId"];
    let form = collect(form, "file", &known).await?;
    let field = |name: &str| form.fields.get(name).map_or("", String::as_str);
    for name in ["containerId", "destinationPath"] {
        if field(name).is_empty() {
            return bad(format!(
                "Fill in the {} first. (Field: {name})",
                in_words(name)
            ));
        }
    }
    let server = match field("serverId") {
        "" => "local",
        id => id,
    };
    actor.check(false, "/servers/{id}/docker", server)?;
    let (container, to) = (field("containerId"), field("destinationPath"));
    let file = form.file.as_ref().map(|f| f.0.clone()).unwrap_or_default();
    files::put(app, actor, server, container, to, &form.file_name, file).await?;
    Ok(json!({"success": true}))
}

pub async fn deploy(State(app): State<App>, headers: HeaderMap, mut form: Multipart) -> Response {
    let actor = match api::actor(&app, &headers).await {
        Ok(actor) => actor,
        Err(answer) => return answer,
    };
    let result = deploy_form(&app, &actor, &mut form).await;
    answer(result, form).await
}

pub async fn to_container(
    State(app): State<App>,
    headers: HeaderMap,
    mut form: Multipart,
) -> Response {
    let actor = match api::actor(&app, &headers).await {
        Ok(actor) => actor,
        Err(answer) => return answer,
    };
    let result = container_form(&app, &actor, &mut form).await;
    answer(result, form).await
}
