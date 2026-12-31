//! What the web interface talks to: the wire format of tRPC with superjson, signed in by cookie.
//! Names are those of Dokploy, whose interface this is. A procedure is answered by `reads` or `writes`
//! when the interface needs its own shape, and by the public API otherwise.

mod actions;
pub mod auth;
pub(crate) mod details;
mod environment;
mod forms;
mod machine;
mod overview;
mod reads;
mod restore;
pub(crate) mod shape;
pub mod sockets;
mod writes;

use axum::Json;
use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Path, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::future::join_all;
use serde_json::{Map, Value, json};

use crate::access::{self, Actor};
use crate::api::{self, Input};
use crate::auth::{Session, User, same_origin};
use crate::error::{AppError, AppResult, bad};
use crate::{App, api_files, jobs, traefik};

const BODY_LIMIT: usize = 32 << 20;

/// The interface asks for the password again when it sees exactly this message.
pub const VERIFY: &str = "SENSITIVE_VERIFICATION_REQUIRED";

/// Procedures that an organization can put behind a recent password check.
const SENSITIVE: &[&str] = &[
    "application.delete",
    "backup.remove",
    "backup.restoreBackupWithLogs",
    "azureDevops.create",
    "azureDevops.update",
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
    "ownershipTransfer.accept",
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
    let user = User::load_blocked(app, session, None).await?;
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

fn held_back(actor: &Actor) -> AppResult<()> {
    match actor.block {
        Some(reason) => Err(AppError::Forbidden(reason)),
        None => Ok(()),
    }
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
    if !crate::sign_in::open_while_blocked(name) {
        held_back(&actor)?;
    }
    if name.starts_with("organization.")
        && let Some(org) = input.get("organizationId").and_then(Value::as_str)
        && org != actor.org_id
    {
        crate::sign_in::check_other(app, &actor, org).await?;
    }
    check_sensitive(app, &actor, name).await?;
    if let Some(value) = crate::server_connect::call(app, &actor, name, &input, writes).await? {
        return Ok(value);
    }
    if let Some(value) = crate::server_admin::call(app, &actor, name, &input, writes).await? {
        return Ok(value);
    }
    if writes {
        let input = match name {
            "server.update" => match crate::server_script::update(app, &actor, input).await? {
                Some(rest) => rest,
                None => return Ok(true.into()),
            },
            _ => input,
        };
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
        "settings.demo"
        | "settings.getPostHogConfig"
        | "whitelabeling.getPublic"
        | "whitelabeling.get" => Value::Null,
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

/// The port of OpenDeploy itself. Closing it depends on how the browser came here.
async fn panel_port(
    app: &App,
    caller: &Caller,
    peer: SocketAddr,
    headers: &HeaderMap,
    input: &Map<String, Value>,
    writes: bool,
) -> AppResult<Value> {
    let Ok(actor) = &caller.actor else {
        return Err(AppError::LoginRequired);
    };
    held_back(actor)?;
    if !actor.is_admin() {
        return Err(AppError::Forbidden("Only owners and admins can see this."));
    }
    if !writes {
        return traefik::panel_port_json(app, actor, peer, headers).await;
    }
    let open = input.get("enable") == Some(&true.into());
    traefik::switch_panel_port(app.clone(), actor.clone(), open, peer, headers).await?;
    Ok(true.into())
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

/// Lists the times that the interface expects as `Date` instead of text, which differs from table to
/// table in Dokploy's schema.
fn find_dates(name: &str, value: &Value, path: &str, found: &mut Map<String, Value>) {
    let area = name.split('.').next().unwrap_or("");
    let parent = path
        .rsplit('.')
        .find(|p| !p.is_empty() && p.parse::<usize>().is_err());
    let expected = match (area, parent) {
        (_, Some("backups" | "deployments")) => false,
        (_, Some("destination")) | ("destination" | "organization" | "user", _) => true,
        _ => {
            matches!(name, "mcp.connections")
                || area == "ownershipTransfer"
                || matches!(
                    name,
                    "settings.getWebServerSettings" | "server.getServerTime"
                )
        }
    };
    let at = |key: &str| match path {
        "" => key.to_string(),
        path => format!("{path}.{key}"),
    };
    match value {
        Value::Array(list) => {
            for (i, item) in list.iter().enumerate() {
                find_dates(name, item, &at(&i.to_string()), found);
            }
        }
        Value::Object(fields) => {
            for (key, value) in fields {
                // The sandbox table keeps "createdAt" as text and its other times as timestamps.
                let time = if area == "sandbox" {
                    matches!(
                        key.as_str(),
                        "expiresAt" | "deadlineAt" | "lastActivityAt" | "killedAt"
                    )
                } else {
                    expected
                        && matches!(
                            key.as_str(),
                            "createdAt" | "updatedAt" | "expiresAt" | "time" | "lastRequest"
                        )
                };
                if time && value.as_str().is_some_and(is_time) {
                    found.insert(at(key), json!(["Date"]));
                } else {
                    find_dates(name, value, &at(key), found);
                }
            }
        }
        _ => {}
    }
}

fn is_time(text: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(text).is_ok()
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
    let (code, number) = code(status);
    let message = jobs::describe(e);
    tracing::debug!("{name} failed: {message}");
    let error = json!({
        "message": message,
        "code": number,
        "data": {"code": code, "httpStatus": status.as_u16(), "path": name},
    });
    (status, json!({"json": error}))
}

fn text<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> &'a str {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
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
    let headers = request.headers().clone();
    let peer = request.extensions().get::<ConnectInfo<SocketAddr>>();
    let peer = peer.map_or(SocketAddr::from(([0, 0, 0, 0], 0)), |c| c.0);
    if text(request.headers(), header::CONTENT_TYPE).starts_with("multipart/form-data") {
        let actor = caller.actor?;
        held_back(&actor)?;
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
        let (app, caller, headers) = (&app, &caller, &headers);
        async move {
            let result = match name.as_str() {
                "settings.getPanelPortStatus" | "settings.togglePanelPort" => {
                    panel_port(app, caller, peer, headers, &unpack(input), writes).await
                }
                _ => call(app, caller, &name, unpack(input), writes).await,
            };
            match result {
                Ok(value) => {
                    let mut data = json!({});
                    let mut dates = Map::new();
                    find_dates(&name, &value, "", &mut dates);
                    if !dates.is_empty() {
                        data["meta"] = json!({"values": dates});
                    }
                    data["json"] = value;
                    (StatusCode::OK, json!({"result": {"data": data}}))
                }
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
    let first = answers
        .first()
        .map_or(StatusCode::OK, |(status, _)| *status);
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
    fn some_times_become_dates() {
        let time = "2026-01-02T03:04:05Z";
        let dates = |name: &str, value: Value| {
            let mut found = Map::new();
            find_dates(name, &value, "", &mut found);
            found.keys().cloned().collect::<Vec<_>>()
        };
        let value = json!([{"createdAt": time, "members": [{"createdAt": time}], "x": time}]);
        assert_eq!(
            dates("organization.all", value.clone()),
            ["0.createdAt", "0.members.0.createdAt"]
        );
        assert!(dates("project.all", value).is_empty());
        let plan = json!({"backups": [{"destination": {"createdAt": time}, "deployments": [{"createdAt": time}]}]});
        assert_eq!(
            dates("user.getBackups", plan),
            ["backups.0.destination.createdAt"]
        );
        assert!(dates("organization.all", json!({"createdAt": "soon"})).is_empty());
    }

    #[test]
    fn errors_keep_the_message_the_interface_looks_for() {
        let (status, error) = failure(AppError::Forbidden(VERIFY), "project.remove");
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(error["json"]["message"], VERIFY);
        assert_eq!(error["json"]["data"]["code"], "FORBIDDEN");
    }
}
