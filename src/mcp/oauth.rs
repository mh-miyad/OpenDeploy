//! Lets a person connect an AI client by signing in, without copying a key: OAuth 2.1 with PKCE and
//! dynamic client registration, as the MCP specification asks for it. The tokens only open `/api/mcp`.

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::{Form, Json};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::Url;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, Row};

use crate::access::Actor;
use crate::api_keys::{NO_API, Refused, person};
use crate::error::{AppError, AppResult, bad};
use crate::util::random;
use crate::webhook::origin;
use crate::{App, jobs};

/// Tells a token of this module from an API key.
pub const PREFIX: &str = "odm_";
const SCOPE: &str = "mcp";
const SCOPES: &[&str] = &[SCOPE];
const MINUTES: i32 = 60;
const DAYS: i32 = 90;
/// Anybody can register a client, so those that nobody connected may not pile up.
const WAITING: i64 = 1000;
const NOT_VALID: &str =
    "This connection request is not valid. Go back to the app and connect again.";

type Fields = HashMap<String, String>;

fn hash(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(token))
}

fn resource(origin: &str) -> String {
    format!("{origin}/api/mcp")
}

/// Where a client that is not signed in learns how to do it.
pub fn challenge(headers: &HeaderMap) -> String {
    format!(
        r#"Bearer resource_metadata="{}/.well-known/oauth-protected-resource/api/mcp", scope="{SCOPE}""#,
        origin(headers)
    )
}

async fn while_on(app: &App, answer: Value) -> Response {
    match super::is_on(app).await {
        Ok(true) => Json(answer).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => e.into_response(),
    }
}

pub async fn about_resource(State(app): State<App>, headers: HeaderMap) -> Response {
    let origin = origin(&headers);
    let answer = json!({
        "resource": resource(&origin), "resource_name": "OpenDeploy", "authorization_servers": [origin],
        "scopes_supported": SCOPES, "bearer_methods_supported": ["header"],
    });
    while_on(&app, answer).await
}

pub async fn about_server(State(app): State<App>, headers: HeaderMap) -> Response {
    let origin = origin(&headers);
    let at = |name: &str| format!("{origin}/api/auth/oauth2/{name}");
    let answer = json!({
        "issuer": origin,
        "authorization_endpoint": at("authorize"),
        "token_endpoint": at("token"),
        "registration_endpoint": at("register"),
        "revocation_endpoint": at("revoke"),
        "scopes_supported": SCOPES,
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "authorization_response_iss_parameter_supported": true,
    });
    while_on(&app, answer).await
}

fn is_loopback(url: &Url) -> bool {
    url.scheme() == "http"
        && matches!(
            url.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
        )
}

/// Whether the browser may be sent here with a code: a website with HTTPS, a program on the same
/// computer, or an app with its own kind of address, such as `cursor://`.
fn is_return(text: &str) -> bool {
    let Ok(url) = Url::parse(text) else {
        return false;
    };
    if text.len() > 2000
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    match url.scheme() {
        "https" => url.host_str().is_some(),
        "http" => is_loopback(&url),
        "about" | "blob" | "data" | "file" | "ftp" | "javascript" | "vbscript" | "view-source"
        | "ws" | "wss" => false,
        _ => true,
    }
}

/// A program on the same computer takes any free port, so only there the port may differ.
fn is_registered(known: &[String], asked: &str) -> bool {
    let plain = |text: &str| {
        let mut url = Url::parse(text).ok().filter(is_loopback)?;
        url.set_port(None).ok()?;
        Some(url)
    };
    known.iter().any(|k| k == asked)
        || plain(asked).is_some_and(|a| known.iter().any(|k| plain(k).as_ref() == Some(&a)))
}

fn failure(status: StatusCode, code: &str, text: &str) -> Response {
    (
        status,
        Json(json!({"error": code, "error_description": text})),
    )
        .into_response()
}

fn broken(e: AppError) -> Response {
    failure(e.status(), "server_error", &jobs::describe(e))
}

pub async fn register(State(app): State<App>, Json(wanted): Json<Value>) -> Response {
    let returns: Vec<String> =
        serde_json::from_value(wanted["redirect_uris"].clone()).unwrap_or_default();
    if returns.is_empty() || returns.len() > 10 || !returns.iter().all(|r| is_return(r)) {
        return failure(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "Give one to ten addresses with https, of this computer, or of an app.",
        );
    }
    let name: String = wanted["client_name"]
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let name = match name.trim() {
        "" => "An app",
        name => name,
    };
    match add_client(&app, name, &returns).await {
        Ok(Some(id)) => (
            StatusCode::CREATED,
            Json(json!({
                "client_id": id, "client_name": name, "redirect_uris": returns, "scope": SCOPE,
                "token_endpoint_auth_method": "none", "response_types": ["code"],
                "grant_types": ["authorization_code", "refresh_token"],
            })),
        )
            .into_response(),
        Ok(None) => failure(
            StatusCode::TOO_MANY_REQUESTS,
            "temporarily_unavailable",
            "Too many apps wait for a connection. Try again tomorrow.",
        ),
        Err(e) => broken(e),
    }
}

async fn add_client(app: &App, name: &str, returns: &[String]) -> AppResult<Option<String>> {
    super::is_on(app)
        .await?
        .then_some(())
        .ok_or(AppError::NotFound)?;
    // `user_id` stays empty until somebody allows the first connection.
    sqlx::query(
        "delete from oauth_client where user_id is null and created_at < now() at time zone 'utc' - interval '1 day'",
    )
    .execute(&app.pool)
    .await?;
    let waiting: i64 =
        sqlx::query_scalar("select count(*) from oauth_client where user_id is null")
            .fetch_one(&app.pool)
            .await?;
    if waiting >= WAITING {
        return Ok(None);
    }
    let id = random(32);
    sqlx::query(
        "insert into oauth_client (id, client_id, name, redirect_uris, scopes, token_endpoint_auth_method, grant_types,
           response_types, public, require_pkce, disabled, created_at, updated_at)
         values ($1, $2, $3, $4, $5, 'none', '{authorization_code,refresh_token}', '{code}', true, true, false,
           now() at time zone 'utc', now() at time zone 'utc')",
    )
    .bind(random(32))
    .bind(&id)
    .bind(name)
    .bind(returns)
    .bind(SCOPES)
    .execute(&app.pool)
    .await?;
    Ok(Some(id))
}

struct Request {
    client: String,
    back: Url,
    challenge: String,
}

impl Request {
    /// The address that takes the browser back to the app.
    fn back(&self, fields: &Fields, issuer: &str, answer: &[(&str, &str)]) -> String {
        let mut url = self.back.clone();
        {
            let mut query = url.query_pairs_mut();
            query.extend_pairs(answer);
            if let Some(state) = fields.get("state") {
                query.append_pair("state", state);
            }
            query.append_pair("iss", issuer);
        }
        url.into()
    }
}

/// Reads what an app asks for. Without a known app and address, nobody may be sent anywhere.
async fn read(app: &App, fields: &Fields) -> AppResult<Request> {
    let text = |name: &str| fields.get(name).map_or("", String::as_str);
    let known: Option<Vec<String>> = sqlx::query_scalar(
        "select redirect_uris from oauth_client where client_id = $1 and not coalesce(disabled, false)",
    )
    .bind(text("client_id"))
    .fetch_optional(&app.pool)
    .await?;
    let asked = text("redirect_uri");
    match (known, Url::parse(asked)) {
        (Some(known), Ok(back)) if is_return(asked) && is_registered(&known, asked) => {
            Ok(Request {
                client: text("client_id").into(),
                back,
                challenge: text("code_challenge").into(),
            })
        }
        _ => bad(NOT_VALID),
    }
}

/// What is wrong with a request whose app and address are known.
fn complaint(
    fields: &Fields,
    request: &Request,
    origin: &str,
) -> Option<(&'static str, &'static str)> {
    let text = |name: &str| fields.get(name).map_or("", String::as_str);
    if text("response_type") != "code" {
        return Some(("unsupported_response_type", "Ask for a code."));
    }
    let is_hash = URL_SAFE_NO_PAD
        .decode(&request.challenge)
        .is_ok_and(|h| h.len() == 32);
    if text("code_challenge_method") != "S256" || !is_hash {
        return Some(("invalid_request", "PKCE with S256 is required."));
    }
    if !is_ours(fields, origin) {
        return Some(("invalid_target", "This is not the address of this server."));
    }
    None
}

fn is_ours(fields: &Fields, origin: &str) -> bool {
    fields.get("resource").is_none_or(|asked| {
        let asked = asked.trim_end_matches('/');
        asked.eq_ignore_ascii_case(origin) || asked.eq_ignore_ascii_case(&resource(origin))
    })
}

/// The app opens this in the browser. The page that follows asks the person, after the sign-in if needed.
pub async fn authorize(
    State(app): State<App>,
    headers: HeaderMap,
    Query(fields): Query<Fields>,
) -> Response {
    let request = match read(&app, &fields).await {
        Ok(request) => request,
        Err(e) => return e.into_response(),
    };
    let issuer = origin(&headers);
    if let Some((code, text)) = complaint(&fields, &request, &issuer) {
        let answer = [("error", code), ("error_description", text)];
        return Redirect::to(&request.back(&fields, &issuer, &answer)).into_response();
    }
    let mut query = Url::parse("http://localhost").expect("the address is valid");
    for name in [
        "client_id",
        "redirect_uri",
        "response_type",
        "code_challenge",
        "code_challenge_method",
        "state",
        "scope",
        "resource",
    ] {
        if let Some(value) = fields.get(name) {
            query.query_pairs_mut().append_pair(name, value);
        }
    }
    let packed = URL_SAFE_NO_PAD.encode(query.query().unwrap_or(""));
    Redirect::to(&format!("/mcp-consent?mcp={packed}")).into_response()
}

/// The answer of the person, given on our own page. Returns where the browser goes next.
pub async fn answer(
    app: &App,
    actor: &Actor,
    headers: &HeaderMap,
    input: &Value,
) -> AppResult<Value> {
    super::is_on(app)
        .await?
        .then_some(())
        .ok_or(AppError::NotFound)?;
    let packed = input["oauth_query"].as_str().unwrap_or("");
    let fields: Fields = Url::parse(&format!("http://localhost/?{packed}"))
        .map(|url| url.query_pairs().into_owned().collect())
        .unwrap_or_default();
    let request = read(app, &fields).await?;
    let issuer = origin(headers);
    if complaint(&fields, &request, &issuer).is_some() {
        return bad(NOT_VALID);
    }
    if input["accept"] != true {
        let url = request.back(&fields, &issuer, &[("error", "access_denied")]);
        return Ok(json!({"url": url}));
    }
    if !actor.may("api") {
        return Err(AppError::Forbidden(NO_API));
    }
    let code = random(48);
    let mut tx = app.pool.begin().await?;
    sqlx::query("update oauth_client set user_id = coalesce(user_id, $2) where client_id = $1")
        .bind(&request.client)
        .bind(&actor.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into oauth_consent (id, client_id, user_id, reference_id, scopes, created_at, updated_at)
         select $1, $2, $3, $4, $5, now() at time zone 'utc', now() at time zone 'utc'
         where not exists (select 1 from oauth_consent where client_id = $2 and user_id = $3 and reference_id = $4)",
    )
    .bind(random(32))
    .bind(&request.client)
    .bind(&actor.id)
    .bind(&actor.org_id)
    .bind(SCOPES)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from verification where identifier like 'mcp:%' and expires_at < now() at time zone 'utc'")
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into verification (id, identifier, value, expires_at, created_at, updated_at)
         values ($1, $2, $3, now() at time zone 'utc' + interval '5 minutes', now() at time zone 'utc', now() at time zone 'utc')",
    )
    .bind(random(32))
    .bind(format!("mcp:{}", hash(&code)))
    .bind(
        json!({
            "client": request.client, "user": actor.id, "organization": actor.org_id,
            "back": fields["redirect_uri"], "challenge": request.challenge,
        })
        .to_string(),
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json!({"url": request.back(&fields, &issuer, &[("code", &code)])}))
}

/// Whom a connection belongs to.
struct Connection {
    client: String,
    user: String,
    organization: String,
}

impl Connection {
    /// Hands out the two tokens, as long as the person did not disconnect the app.
    async fn issue(&self, tx: &mut PgConnection) -> AppResult<Option<Value>> {
        let allowed: bool = sqlx::query_scalar(
            "select exists (select 1 from oauth_consent where client_id = $1 and user_id = $2 and reference_id = $3)",
        )
        .bind(&self.client)
        .bind(&self.user)
        .bind(&self.organization)
        .fetch_one(&mut *tx)
        .await?;
        if !allowed {
            return Ok(None);
        }
        for table in ["oauth_access_token", "oauth_refresh_token"] {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "delete from {table} where expires_at < now() at time zone 'utc'"
            )))
            .execute(&mut *tx)
            .await?;
        }
        let refresh_id = random(32);
        let (access, refresh) = (
            format!("{PREFIX}{}", random(64)),
            format!("{PREFIX}r_{}", random(64)),
        );
        sqlx::query(
            "with refreshed as (
               insert into oauth_refresh_token (id, token, client_id, user_id, reference_id, scopes, created_at, expires_at)
               values ($1, $2, $3, $4, $5, $6, now() at time zone 'utc', now() at time zone 'utc' + $7 * interval '1 day')
               returning id)
             insert into oauth_access_token (id, token, client_id, user_id, reference_id, scopes, refresh_id, created_at, expires_at)
             select $8, $9, $3, $4, $5, $6, id, now() at time zone 'utc', now() at time zone 'utc' + $10 * interval '1 minute'
             from refreshed",
        )
        .bind(&refresh_id)
        .bind(hash(&refresh))
        .bind(&self.client)
        .bind(&self.user)
        .bind(&self.organization)
        .bind(SCOPES)
        .bind(DAYS)
        .bind(random(32))
        .bind(hash(&access))
        .bind(MINUTES)
        .execute(&mut *tx)
        .await?;
        Ok(Some(json!({
            "access_token": access, "token_type": "Bearer", "expires_in": MINUTES * 60,
            "refresh_token": refresh, "scope": SCOPE,
        })))
    }
}

async fn redeem(app: &App, fields: &Fields) -> AppResult<Option<Value>> {
    let text = |name: &str| fields.get(name).map_or("", String::as_str);
    let found: Option<(String, bool)> = sqlx::query_as(
        "delete from verification where identifier = $1 returning value, expires_at > now() at time zone 'utc'",
    )
    .bind(format!("mcp:{}", hash(text("code"))))
    .fetch_optional(&app.pool)
    .await?;
    let Some((value, true)) = found else {
        return Ok(None);
    };
    let kept: Value = serde_json::from_str(&value).map_err(anyhow::Error::from)?;
    let of = |name: &str| kept[name].as_str().unwrap_or("").to_string();
    if of("client") != text("client_id")
        || fields.get("redirect_uri").is_some_and(|b| *b != of("back"))
        || of("challenge") != hash(text("code_verifier"))
    {
        return Ok(None);
    }
    let connection = Connection {
        client: of("client"),
        user: of("user"),
        organization: of("organization"),
    };
    let mut tx = app.pool.begin().await?;
    let tokens = connection.issue(&mut tx).await?;
    tx.commit().await?;
    Ok(tokens)
}

async fn refresh(app: &App, fields: &Fields) -> AppResult<Option<Value>> {
    let text = |name: &str| fields.get(name).map_or("", String::as_str);
    let mut tx = app.pool.begin().await?;
    // An answer can get lost on the way, so a token that was just used still works for a minute.
    let found = sqlx::query(
        "select id, user_id, coalesce(reference_id, ''), revoked < now() at time zone 'utc' - interval '1 minute'
         from oauth_refresh_token
         where token = $1 and client_id = $2 and expires_at > now() at time zone 'utc' for update",
    )
    .bind(hash(text("refresh_token")))
    .bind(text("client_id"))
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = found else {
        return Ok(None);
    };
    let connection = Connection {
        client: text("client_id").into(),
        user: row.get(1),
        organization: row.get(2),
    };
    if row.get::<Option<bool>, _>(3) == Some(true) {
        // Somebody kept a copy of an old token, so nobody may go on with this connection.
        sqlx::query(
            "delete from oauth_refresh_token where client_id = $1 and user_id = $2 and reference_id = $3",
        )
        .bind(&connection.client)
        .bind(&connection.user)
        .bind(&connection.organization)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(None);
    }
    sqlx::query(
        "update oauth_refresh_token set revoked = coalesce(revoked, now() at time zone 'utc') where id = $1",
    )
    .bind(row.get::<String, _>(0))
    .execute(&mut *tx)
    .await?;
    let tokens = connection.issue(&mut tx).await?;
    tx.commit().await?;
    Ok(tokens)
}

pub async fn token(
    State(app): State<App>,
    headers: HeaderMap,
    Form(fields): Form<Fields>,
) -> Response {
    if !is_ours(&fields, &origin(&headers)) {
        return failure(
            StatusCode::BAD_REQUEST,
            "invalid_target",
            "This is not the address of this server.",
        );
    }
    let tokens = match fields.get("grant_type").map(String::as_str) {
        Some("authorization_code") => redeem(&app, &fields).await,
        Some("refresh_token") => refresh(&app, &fields).await,
        _ => {
            return failure(
                StatusCode::BAD_REQUEST,
                "unsupported_grant_type",
                "Use authorization_code or refresh_token.",
            );
        }
    };
    match tokens {
        Ok(Some(tokens)) => Json(tokens).into_response(),
        Ok(None) => failure(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "This connection has ended. Connect again.",
        ),
        Err(e) => broken(e),
    }
}

/// An app signs itself out. The access tokens go with the refresh token they came from.
pub async fn revoke(State(app): State<App>, Form(fields): Form<Fields>) -> Response {
    let token = hash(fields.get("token").map_or("", String::as_str));
    let done = sqlx::query(
        "with access as (delete from oauth_access_token where token = $1)
         delete from oauth_refresh_token where token = $1",
    )
    .bind(token)
    .execute(&app.pool)
    .await;
    match done {
        Ok(_) => Json(json!({})).into_response(),
        Err(e) => broken(e.into()),
    }
}

/// Whom an access token stands for.
pub async fn actor(app: &App, token: &str) -> Result<Actor, Refused> {
    let (id, email, organization): (String, String, String) = sqlx::query_as(
        r#"select u.id, u.email, t.reference_id from oauth_access_token t join "user" u on u.id = t.user_id
           where t.token = $1 and t.expires_at > now() at time zone 'utc' and t.reference_id is not null
             and coalesce(u.banned, false) = false"#,
    )
    .bind(hash(token))
    .fetch_optional(&app.pool)
    .await?
    .ok_or(Refused::Invalid)?;
    person(app, id, email, &organization).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_only_go_to_safe_addresses() {
        for good in [
            "https://claude.ai/api/mcp/auth_callback",
            "http://localhost:3118/callback",
            "http://127.0.0.1/callback",
            "http://[::1]:9000/",
            "cursor://anysphere.cursor-mcp/oauth/callback",
        ] {
            assert!(is_return(good), "{good}");
        }
        for wrong in [
            "",
            "/callback",
            "http://example.com/callback",
            "http://localhost.example.com/",
            "http://127.0.0.1@example.com/",
            "https://user:pass@example.com/",
            "https://example.com/#part",
            "javascript:alert(1)",
            "data:text/html,x",
        ] {
            assert!(!is_return(wrong), "{wrong}");
        }
    }

    #[test]
    fn only_programs_on_this_computer_choose_their_port() {
        let known = [
            "http://localhost/callback".to_string(),
            "https://claude.ai/api/mcp/auth_callback".to_string(),
        ];
        assert!(is_registered(&known, "http://localhost:51234/callback"));
        assert!(is_registered(
            &known,
            "https://claude.ai/api/mcp/auth_callback"
        ));
        for wrong in [
            "http://localhost:51234/other",
            "http://127.0.0.1:51234/callback",
            "https://claude.ai:8443/api/mcp/auth_callback",
            "https://claude.ai/api/mcp/auth_callback/",
            "https://claude.ai.example.com/api/mcp/auth_callback",
        ] {
            assert!(!is_registered(&known, wrong), "{wrong}");
        }
    }

    #[test]
    fn the_answer_keeps_what_the_app_sent() {
        let request = Request {
            client: "c".into(),
            back: Url::parse("https://app.example.com/cb?a=1").unwrap(),
            challenge: String::new(),
        };
        let fields = Fields::from([("state".to_string(), "x y&z".to_string())]);
        assert_eq!(
            request.back(&fields, "https://panel.example.com", &[("code", "k")]),
            "https://app.example.com/cb?a=1&code=k&state=x+y%26z&iss=https%3A%2F%2Fpanel.example.com"
        );
    }

    #[test]
    fn a_request_needs_pkce_and_our_address() {
        let origin = "https://panel.example.com";
        // The pair from RFC 7636, appendix B.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(hash(verifier), challenge);
        let request = Request {
            client: "c".into(),
            back: Url::parse("https://app.example.com/cb").unwrap(),
            challenge: challenge.into(),
        };
        let fields = |changed: &str, value: &str| {
            let mut fields: Fields = [
                ("response_type", "code"),
                ("code_challenge_method", "S256"),
                ("resource", "https://panel.example.com/api/mcp"),
            ]
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .into();
            fields.insert(changed.into(), value.into());
            complaint(&fields, &request, origin).map(|(code, _)| code)
        };
        assert_eq!(fields("state", "1"), None);
        assert_eq!(fields("resource", "https://Panel.example.com/"), None);
        assert_eq!(
            fields("resource", "https://other.example.com/api/mcp"),
            Some("invalid_target")
        );
        assert_eq!(
            fields("code_challenge_method", "plain"),
            Some("invalid_request")
        );
        assert_eq!(
            fields("response_type", "token"),
            Some("unsupported_response_type")
        );
    }
}
