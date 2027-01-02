//! Signing in and out, as JSON for the web interface.

use std::net::SocketAddr;

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use crate::access::Actor;
use crate::auth::{self, Login, NewOwner, Session, same_origin};
use crate::error::{AppError, AppResult, bad};
use crate::two_factor::{self, Answer};
use crate::{App, jobs, members, orgs, passkeys};

fn refusal(status: StatusCode, message: &str) -> Response {
    let code = super::code(status).0;
    (status, Json(json!({"message": message, "code": code}))).into_response()
}

fn done() -> Response {
    Json(json!({"success": true})).into_response()
}

/// The session cookies of a response that was made for a page.
fn with_cookies(from: Response, body: Value) -> Response {
    let mut answer = Json(body).into_response();
    for cookie in from.headers().get_all(header::SET_COOKIE) {
        answer
            .headers_mut()
            .append(header::SET_COOKIE, cookie.clone());
    }
    answer
}

pub async fn read(
    State(app): State<App>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> Response {
    let work = async {
        let session = Session::find(&app, &headers).await?;
        match (name.as_str(), session) {
            ("get-session", None) => Ok(Value::Null),
            ("get-session", Some(session)) => {
                let actor = super::actor(&app, session).await?;
                Ok(json!({
                    "user": {"id": actor.id, "email": actor.email},
                    "session": {"activeOrganizationId": actor.org_id},
                }))
            }
            ("list-accounts", None) => Err(AppError::LoginRequired),
            ("list-accounts", Some(session)) => Ok(sqlx::query_scalar(
                r#"select coalesce(jsonb_agg(jsonb_build_object('id', id, 'accountId', account_id, 'providerId', provider_id)), '[]')
                   from account where user_id = $1"#,
            )
            .bind(&session.id)
            .fetch_one(&app.pool)
            .await?),
            _ => Err(AppError::NotFound),
        }
    };
    match work.await {
        Ok(value) => Json(value).into_response(),
        Err(e) => refusal(e.status(), &jobs::describe(e)),
    }
}

pub async fn write(
    State(app): State<App>,
    Path(name): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Response {
    if !same_origin(&headers) {
        return refusal(StatusCode::FORBIDDEN, "Cross-site request rejected.");
    }
    let result = match open(&app, &name, peer, &headers, &input).await {
        Ok(Some(response)) => Ok(response),
        Ok(None) => signed_in(&app, &name, &headers, input).await,
        Err(e) => Err(e),
    };
    result.unwrap_or_else(|e| refusal(e.status(), &jobs::describe(e)))
}

/// Requests of someone who is not signed in yet.
async fn open(
    app: &App,
    name: &str,
    peer: SocketAddr,
    headers: &HeaderMap,
    input: &Value,
) -> AppResult<Option<Response>> {
    let text = |field: &str| input[field].as_str().unwrap_or("").to_string();
    Ok(Some(match name {
        "sign-in/email" => {
            let ip = auth::client_ip(peer.ip(), headers);
            match auth::check_login(app, ip, headers, &text("email"), text("password")).await? {
                Login::Blocked => refusal(StatusCode::TOO_MANY_REQUESTS, Login::BLOCKED),
                Login::Wrong => refusal(StatusCode::UNAUTHORIZED, Login::WRONG),
                Login::Good {
                    user,
                    two_factor: true,
                } => with_cookies(
                    two_factor::challenge(app, headers, user, "/".into()),
                    json!({"twoFactorRedirect": true}),
                ),
                Login::Good { user, .. } => sign_in(app, headers, &user).await?,
            }
        }
        "sign-up/email" => {
            let invitation = headers
                .get("x-dokploy-token")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            let user = if invitation.is_empty() {
                let owner = NewOwner {
                    name: text("name"),
                    last_name: text("lastName"),
                    email: text("email"),
                    password: text("password"),
                };
                auth::create_owner(app, owner).await?
            } else {
                let (name, last) = (text("name"), text("lastName"));
                members::sign_up(app, invitation, &name, &last, text("password")).await?
            };
            sign_in(app, headers, &user).await?
        }
        "passkey/sign-in-options" => passkeys::ask_login(State(app.clone()), headers.clone()).await,
        "passkey/sign-in" => {
            let input = serde_json::from_value(input.clone()).map_err(|_| {
                AppError::BadRequest("The answer of the browser is incomplete.".into())
            })?;
            let response = passkeys::login(State(app.clone()), headers.clone(), Json(input)).await;
            if !response.status().is_success() {
                return Ok(Some(response));
            }
            let (parts, body) = response.into_parts();
            let body = axum::body::to_bytes(body, 64 * 1024)
                .await
                .map_err(anyhow::Error::from)?;
            let answer: Value = serde_json::from_slice(&body).map_err(anyhow::Error::from)?;
            with_cookies(
                Response::from_parts(parts, axum::body::Body::empty()),
                json!({"twoFactorRedirect": answer["next"] == "/login/code"}),
            )
        }
        // The same call finishes a sign-in and, for someone who is signed in, the setup.
        "two-factor/verify-totp" if Session::find(app, headers).await?.is_none() => {
            match two_factor::answer_challenge(app, headers, &text("code")).await? {
                Answer::SignedIn(response) => with_cookies(response, json!({"success": true})),
                Answer::StartAgain => refusal(
                    StatusCode::UNAUTHORIZED,
                    "That took too long or had too many wrong codes. Sign in again.",
                ),
                Answer::Refused(error) => refusal(StatusCode::UNAUTHORIZED, error),
            }
        }
        _ => return Ok(None),
    }))
}

async fn sign_in(app: &App, headers: &HeaderMap, user: &str) -> AppResult<Response> {
    let response = auth::start_session(app, headers, user, "/").await?;
    Ok(with_cookies(response, json!({"user": {"id": user}})))
}

async fn require_recent(app: &App, actor: &Actor) -> AppResult<()> {
    if super::verified_lately(app, &actor.token).await? {
        return Ok(());
    }
    Err(AppError::Forbidden(super::VERIFY))
}

async fn signed_in(
    app: &App,
    name: &str,
    headers: &HeaderMap,
    input: Value,
) -> AppResult<Response> {
    let text = |field: &str| input[field].as_str().unwrap_or("").to_string();
    let session = Session::find(app, headers).await?;
    if name == "sign-out" {
        return match session {
            Some(session) => Ok(with_cookies(
                auth::logout(State(app.clone()), session).await?,
                json!({"success": true}),
            )),
            None => Ok(done()),
        };
    }
    let session = session.ok_or(AppError::LoginRequired)?;
    let state = State(app.clone());
    // These work without any organization, or change which one is active.
    match name {
        "organization/set-active" => {
            orgs::set_active(app, &session, &text("organizationId")).await?;
            return Ok(done());
        }
        "organization/accept-invitation" => {
            members::join_signed_in(app, &session, &text("invitationId")).await?;
            return Ok(done());
        }
        _ => {}
    }
    let actor = super::actor(app, session).await?;
    let factor = name.starts_with("two-factor/") || name.starts_with("passkey/");
    if !factor {
        super::held_back(&actor)?;
    } else if (name.starts_with("passkey/") || name == "two-factor/enable")
        && !crate::sign_in::can_change_factors(app, &actor).await?
    {
        return Err(AppError::Forbidden(crate::sign_in::PASSKEY_REQUIRED));
    }
    match name {
        "oauth2/consent" => {
            // Whoever may connect an app has the same power as with a new API key.
            super::check_sensitive(app, &actor, "user.createApiKey").await?;
            let next = crate::mcp::oauth::answer(app, &actor, headers, &input).await?;
            return Ok(Json(next).into_response());
        }
        "two-factor/enable" => {
            let (secret, codes) = two_factor::prepare(app, &actor, text("password")).await?;
            let uri = two_factor::address(&actor, &secret);
            return Ok(Json(json!({"totpURI": uri, "backupCodes": codes})).into_response());
        }
        "two-factor/verify-totp" => {
            if two_factor::finish(app, &actor, &text("code"))
                .await?
                .is_some()
            {
                return bad(two_factor::WRONG_CODE);
            }
        }
        "two-factor/generate-backup-codes" => {
            let codes = two_factor::replace_codes(app, &actor, text("password")).await?;
            return Ok(Json(json!({"backupCodes": codes})).into_response());
        }
        "two-factor/disable" => {
            auth::confirm_password(app, &actor, text("password")).await?;
            two_factor::reset(&app.pool, &actor.id).await?;
        }
        "passkey/register-options" => {
            require_recent(app, &actor).await?;
            return passkeys::ask_new(app, &actor, headers, &text("name")).await;
        }
        "passkey/register" => {
            let input = serde_json::from_value(input).map_err(|_| {
                AppError::BadRequest("The answer of the browser is incomplete.".into())
            })?;
            return Ok(passkeys::finish(state, actor, headers.clone(), Json(input)).await);
        }
        "passkey/delete" => {
            require_recent(app, &actor).await?;
            passkeys::forget(app, &actor, &text("id")).await?;
        }
        "organization/cancel-invitation" => {
            actor.check(false, "/members/invitations/delete", "")?;
            members::take_back(app, &actor, &text("invitationId")).await?;
        }
        "organization/remove-member" => {
            actor.check(false, "/members/{id}/delete", "")?;
            let target = text("memberIdOrEmail");
            let target = target.trim();
            let member_id: String = sqlx::query_scalar(
                r#"select m.id from member m join "user" u on u.id = m.user_id
                   where m.organization_id = $1 and (m.id = $2 or lower(u.email) = lower($2))
                   order by (m.id = $2) desc limit 1"#,
            )
            .bind(&actor.org_id)
            .bind(target)
            .fetch_optional(&app.pool)
            .await?
            .ok_or(AppError::NotFound)?;
            let _ = members::remove(state, actor, Path(member_id)).await?;
        }
        _ => return Err(AppError::NotFound),
    }
    Ok(done())
}
