//! What the web interface talks to: the wire format of tRPC with superjson, signed in by cookie.
//! Names are those of Dokploy, whose interface this is. A procedure is answered by `reads` or `writes`
//! when the interface needs its own shape, and by the public API otherwise.

pub mod auth;
mod reads;
mod shape;
pub mod sockets;
mod writes;

use axum::Json;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::future::join_all;
use serde_json::{Map, Value, json};

use crate::access::{self, Actor};
use crate::api::{self, Input};
use crate::auth::{Session, User, same_origin};
use crate::error::{AppError, AppResult, bad};
use crate::{App, api_files, jobs};

const BODY_LIMIT: usize = 32 << 20;

/// The interface asks for the password again when it sees exactly this message.
pub const VERIFY: &str = "SENSITIVE_VERIFICATION_REQUIRED";

/// Procedures that an organization can put behind a recent password check.
const SENSITIVE: &[&str] = &[
    "application.delete",
    "backup.remove",
    "backup.restoreBackupWithLogs",
    "bitbucket.create",
    "bitbucket.update",
    "cluster.removeWorker",
    "compose.delete",
    "destination.create",
    "destination.remove",
    "destination.update",
    "dnsProvider.create",
    "dnsProvider.createRecord",
    "dnsProvider.deleteRecord",
    "dnsProvider.remove",
    "dnsProvider.update",
    "dnsProvider.updateRecord",
    "dockerVolume.deleteVolumeFile",
    "dockerVolume.removeVolume",
    "environment.remove",
    "gitProvider.remove",
    "gitProvider.toggleShare",
    "gitea.create",
    "gitea.update",
    "github.update",
    "gitlab.create",
    "gitlab.update",
    "libsql.remove",
    "mariadb.remove",
    "mongo.remove",
    "mysql.remove",
    "organization.delete",
    "organization.inviteMember",
    "organization.removeInvitation",
    "organization.updateMemberRole",
    "organization.updateSensitiveActionVerification",
    "organization.updateSignInRequirement",
    "postgres.remove",
    "project.remove",
    "redis.remove",
    "registry.create",
    "registry.remove",
    "registry.update",
    "sensitiveAction.ensureVerified",
    "server.remove",
    "serverSecurity.removeAuthorizedKey",
    "serverSecurity.updateSshSettings",
    "settings.cleanAll",
    "settings.cleanDockerPrune",
    "settings.cleanUnusedVolumes",
    "sshKey.create",
    "sshKey.remove",
    "sshKey.update",
    "user.assignPermissions",
    "user.createApiKey",
    "user.createUserWithCredentials",
    "user.deleteApiKey",
    "user.remove",
    "user.sendInvitation",
    "vaultProvider.create",
    "vaultProvider.remove",
    "vaultProvider.update",
    "volumeBackups.delete",
    "volumeBackups.restoreVolumeBackupWithLogs",
];

/// Who asks. Most procedures need an organization, a few only a session or nothing at all.
struct Caller {
    session: Option<Session>,
    actor: AppResult<Actor>,
}

async fn caller(app: &App, headers: &HeaderMap) -> AppResult<Caller> {
    let Some(session) = Session::find(app, headers).await? else {
        return Ok(Caller {
            session: None,
            actor: Err(AppError::LoginRequired),
        });
    };
    let actor = actor(app, session.clone()).await;
    Ok(Caller {
        session: Some(session),
        actor,
    })
}

async fn actor(app: &App, session: Session) -> AppResult<Actor> {
    let user = User::load(app, session, None).await?;
    let limits = access::limits(app, &user.id, &user.org_id, &user.role).await?;
    Ok(Actor { user, limits })
}

/// Whether the person signed in or typed the password within the last five minutes.
pub async fn verified_lately(app: &App, token: &str) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select coalesce(greatest(created_at, sensitive_verified_at) > now() at time zone 'utc' - interval '5 minutes', false)
         from session where token = $1",
    )
    .bind(token)
    .fetch_optional(&app.pool)
    .await?
    .unwrap_or(false))
}

async fn check_sensitive(app: &App, actor: &Actor, name: &str) -> AppResult<()> {
    if !SENSITIVE.contains(&name) {
        return Ok(());
    }
    let required: bool = sqlx::query_scalar(
        "select require_sensitive_action_verification from organization where id = $1",
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    if required && !verified_lately(app, &actor.token).await? {
        return Err(AppError::Forbidden(VERIFY));
    }
    Ok(())
}

async fn call(
    app: &App,
    caller: &Caller,
    name: &str,
    input: Map<String, Value>,
    writes: bool,
) -> AppResult<Value> {
    if let Some(answer) = public(app, caller, name, &input).await? {
        return Ok(answer);
    }
    let actor = match &caller.actor {
        Ok(actor) => actor.clone(),
        Err(AppError::Forbidden(m)) => return Err(AppError::Forbidden(m)),
        Err(_) => return Err(AppError::LoginRequired),
    };
    check_sensitive(app, &actor, name).await?;
    if writes {
        let input = match writes::run(app, &actor, name, input).await? {
            writes::Outcome::Done(value) => return Ok(value),
            writes::Outcome::Pass(input) => input,
        };
        return api::call(app.clone(), actor, name, Input::new(input), None).await;
    }
    let input = Input::new(input);
    match reads::run(app, &actor, name, &input).await? {
        Some(value) => Ok(value),
        None => api::call(app.clone(), actor, name, input, Some(true)).await,
    }
}

/// Answers that need no organization.
async fn public(
    app: &App,
    caller: &Caller,
    name: &str,
    input: &Map<String, Value>,
) -> AppResult<Option<Value>> {
    Ok(Some(match name {
        "settings.isCloud" | "sso.showSignInWithSSO" | "sso.enforceSSO" => false.into(),
        "settings.demo" | "whitelabeling.getPublic" | "whitelabeling.get" => Value::Null,
        "settings.health" => json!({"status": "ok"}),
        "settings.isAdminPresent" => crate::auth::has_owner(app).await?.into(),
        "user.session" => match (&caller.session, &caller.actor) {
            (Some(session), Ok(actor)) => json!({
                "user": {"id": session.id},
                "session": {"activeOrganizationId": actor.org_id},
            }),
            _ => Value::Null,
        },
        "user.getUserByToken" => {
            let token = input.get("token").and_then(Value::as_str).unwrap_or("");
            crate::members::invitation_json(app, token).await?
        }
        _ => return Ok(None),
    }))
}

/// Reads one superjson value. Keys that the client had set to undefined are left out.
fn unpack(mut wrapped: Value) -> Map<String, Value> {
    let missing: Vec<String> = wrapped["meta"]["values"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, kind)| kind[0] == "undefined")
        .map(|(path, _)| path.clone())
        .collect();
    let mut value = wrapped["json"].take();
    for path in missing {
        let mut at = &mut value;
        let mut parts = path.split('.').peekable();
        while let Some(part) = parts.next() {
            if parts.peek().is_none() {
                if let Some(object) = at.as_object_mut() {
                    object.remove(part);
                }
                break;
            }
            let next = match at {
                Value::Array(list) => part.parse().ok().and_then(|i: usize| list.get_mut(i)),
                Value::Object(object) => object.get_mut(part),
                _ => None,
            };
            let Some(next) = next else { break };
            at = next;
        }
    }
    match value {
        Value::Object(object) => object,
        Value::Null => Map::new(),
        // A few procedures take a bare value.
        other => Map::from_iter([("value".to_string(), other)]),
    }
}

fn code(status: StatusCode) -> (&'static str, i32) {
    match status {
        StatusCode::BAD_REQUEST => ("BAD_REQUEST", -32600),
        StatusCode::UNAUTHORIZED => ("UNAUTHORIZED", -32001),
        StatusCode::FORBIDDEN => ("FORBIDDEN", -32003),
        StatusCode::NOT_FOUND => ("NOT_FOUND", -32004),
        StatusCode::METHOD_NOT_ALLOWED => ("METHOD_NOT_SUPPORTED", -32005),
        StatusCode::BAD_GATEWAY => ("BAD_GATEWAY", -32603),
        _ => ("INTERNAL_SERVER_ERROR", -32603),
    }
}

/// The error object of tRPC, and the HTTP status that goes with it.
fn failure(e: AppError, name: &str) -> (StatusCode, Value) {
    let status = e.status();
    if status == StatusCode::NOT_FOUND {
        tracing::debug!("{name}: not found");
    }
    let (code, number) = code(status);
    let message = match e {
        AppError::NotFound => "This was not found.".into(),
        AppError::LoginRequired => "Sign in again.".into(),
        e => jobs::describe(e),
    };
    let error = json!({
        "message": message,
        "code": number,
        "data": {"code": code, "httpStatus": status.as_u16(), "path": name},
    });
    (status, json!({"json": error}))
}

fn text<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> &'a str {
    headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
}

pub async fn handle(
    State(app): State<App>,
    Path(names): Path<String>,
    request: Request,
) -> Response {
    let writes = request.method() == Method::POST;
    if writes && !same_origin(request.headers()) {
        let (status, error) = failure(AppError::Forbidden("Cross-site request rejected."), &names);
        return (status, Json(json!({"error": error}))).into_response();
    }
    match answer(app, &names, request, writes).await {
        Ok(response) => response,
        Err(e) => {
            let (status, error) = failure(e, &names);
            (status, Json(json!({"error": error}))).into_response()
        }
    }
}

async fn answer(app: App, names: &str, request: Request, writes: bool) -> AppResult<Response> {
    let query: Map<String, Value> =
        serde_urlencoded::from_str(request.uri().query().unwrap_or("")).unwrap_or_default();
    let batch = query.get("batch").is_some_and(|b| b == "1");
    let caller = caller(&app, request.headers()).await?;
    if text(request.headers(), header::CONTENT_TYPE).starts_with("multipart/form-data") {
        let actor = caller.actor?;
        let value = api_files::receive(app, actor, names, request).await?;
        return Ok(Json(json!({"result": {"data": {"json": value}}})).into_response());
    }
    let input: Value = if writes {
        let body = axum::body::to_bytes(request.into_body(), BODY_LIMIT)
            .await
            .map_err(|_| AppError::BadRequest("The request is too large.".into()))?;
        if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body)
                .map_err(|_| AppError::BadRequest("The request is not JSON.".into()))?
        }
    } else {
        let text = query.get("input").and_then(Value::as_str).unwrap_or("null");
        serde_json::from_str(text)
            .map_err(|_| AppError::BadRequest("The input is not JSON.".into()))?
    };
    let one = |name: String, input: Value| {
        let (app, caller) = (&app, &caller);
        async move {
            match call(app, caller, &name, unpack(input), writes).await {
                Ok(value) => (
                    StatusCode::OK,
                    json!({"result": {"data": {"json": value}}}),
                ),
                Err(e) => {
                    let (status, error) = failure(e, &name);
                    (status, json!({"error": error}))
                }
            }
        }
    };
    if !batch {
        let (status, body) = one(names.into(), input).await;
        return Ok((status, Json(body)).into_response());
    }
    let names: Vec<&str> = names.split(',').collect();
    if names.len() > 200 {
        return bad("Too many calls at once.");
    }
    let calls = names
        .iter()
        .enumerate()
        .map(|(i, name)| one(name.to_string(), input[i.to_string()].clone()));
    let answers = join_all(calls).await;
    let first = answers.first().map_or(StatusCode::OK, |(status, _)| *status);
    let status = if answers.iter().all(|(status, _)| *status == first) {
        first
    } else {
        StatusCode::MULTI_STATUS
    };
    let bodies: Vec<Value> = answers.into_iter().map(|(_, body)| body).collect();
    Ok((status, Json(bodies)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undefined_keys_are_dropped() {
        let input = unpack(json!({
            "json": {"a": 1, "b": null, "c": {"d": null, "e": null}, "f": [{"g": null}]},
            "meta": {"values": {"b": ["undefined"], "c.d": ["undefined"], "f.0.g": ["undefined"], "x.y": ["undefined"]}},
        }));
        assert_eq!(
            Value::Object(input),
            json!({"a": 1, "c": {"e": null}, "f": [{}]})
        );
        assert!(unpack(json!({"json": null})).is_empty());
        assert_eq!(unpack(json!({"json": "x"}))["value"], "x");
    }

    #[test]
    fn errors_keep_the_message_the_interface_looks_for() {
        let (status, error) = failure(AppError::Forbidden(VERIFY), "project.remove");
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(error["json"]["message"], VERIFY);
        assert_eq!(error["json"]["data"]["code"], "FORBIDDEN");
    }
}
