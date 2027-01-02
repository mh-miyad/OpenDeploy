use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use axum::Form;
use axum::extract::{ConnectInfo, FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{AppendHeaders, IntoResponse, Redirect, Response};
use maud::html;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, Row};

use crate::access::Actor;
use crate::error::{AppError, AppResult, bad};
use crate::util::{is_docker_name, now_iso, random};
use crate::{App, crypto, two_factor, ui};

const COOKIE: &str = "opendeploy_session";
const MAX_FAILURES: usize = 10;
/// Wrong passwords for one account, no matter from how many computers they come.
const MAX_GUESSES: usize = 5;
/// Wrong passwords from one address, for any accounts. Several people can share an address.
const MAX_GUESSES_OF_ADDRESS: usize = 20;
/// Marks a browser in which an account was signed in before.
const KNOWN: &str = "opendeploy_known";
const KNOWN_SECONDS: u32 = 180 * 24 * 60 * 60;
const FAILURE_WINDOW: Duration = Duration::from_secs(15 * 60);

static DUMMY_HASH: LazyLock<String> =
    LazyLock::new(|| bcrypt::hash("no such account", 10).expect("bcrypt cost is valid"));

/// The owner controls the whole machine, and the first visitor becomes the owner. A panel that was
/// installed and forgotten must not wait for a stranger, so only a fresh start allows it.
const CLAIM_WINDOW: Duration = Duration::from_secs(60 * 60);

static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);

/// Starts the time in which the owner account can be created, and tells whether it is missing.
pub async fn await_owner(app: &App) -> AppResult<bool> {
    LazyLock::force(&STARTED);
    Ok(!has_owner(app).await?)
}

fn may_claim(since_start: Duration) -> AppResult<()> {
    if since_start > CLAIM_WINDOW {
        return bad(
            "For safety, the first account can only be created within an hour after OpenDeploy starts. Run this on the server, then try again: sudo systemctl restart opendeploy",
        );
    }
    Ok(())
}

type Failures = HashMap<(IpAddr, String), Vec<Instant>>;

#[derive(Clone, Default)]
pub struct LoginLimiter(Arc<Mutex<Failures>>);

impl LoginLimiter {
    pub(crate) fn ssh_attempt(&self, ip: IpAddr, user: &str) -> AppResult<()> {
        let by_host = (ip, "vps".to_owned());
        let by_user = (IpAddr::from([0; 4]), format!("vps:{user}"));
        if self.blocked(&by_host) || self.blocked(&by_user) {
            return bad("Too many VPS connections. Wait 15 minutes.");
        }
        self.fail(by_host);
        self.fail(by_user);
        Ok(())
    }

    pub(crate) fn connect_allowed(&self, ip: IpAddr) -> AppResult<()> {
        if self.blocked(&(ip, "connect".to_owned())) {
            return bad("Too many attempts. Wait 15 minutes.");
        }
        Ok(())
    }

    pub(crate) fn connect_failed(&self, ip: IpAddr) {
        self.fail((ip, "connect".to_owned()));
    }

    pub(crate) fn ssh_look(&self, ip: IpAddr, user: &str) -> AppResult<()> {
        let key = (ip, format!("look:{user}"));
        if self.blocked(&key) {
            return bad("Too many attempts. Wait 15 minutes.");
        }
        self.fail(key);
        Ok(())
    }

    /// Counts a try before the password is checked, because many can arrive at the same moment.
    fn attempt(&self, key: &(IpAddr, String), most: usize) -> bool {
        let mut map = self.0.lock().unwrap();
        map.retain(|_, times| {
            times.retain(|t| t.elapsed() < FAILURE_WINDOW);
            !times.is_empty()
        });
        let times = map.entry(key.clone()).or_default();
        let allowed = times.len() < most;
        if allowed {
            times.push(Instant::now());
        }
        allowed
    }

    /// Takes back one try that was no wrong guess. The others stay, so that someone who guesses
    /// does not get new tries whenever the owner signs in.
    fn forgive(&self, key: &(IpAddr, String)) {
        if let Some(times) = self.0.lock().unwrap().get_mut(key) {
            times.pop();
        }
    }

    fn blocked(&self, key: &(IpAddr, String)) -> bool {
        let mut map = self.0.lock().unwrap();
        map.retain(|_, times| {
            times.retain(|t| t.elapsed() < FAILURE_WINDOW);
            !times.is_empty()
        });
        map.get(key).is_some_and(|t| t.len() >= MAX_FAILURES)
    }

    fn fail(&self, key: (IpAddr, String)) {
        self.0
            .lock()
            .unwrap()
            .entry(key)
            .or_default()
            .push(Instant::now());
    }

    fn clear(&self, key: &(IpAddr, String)) {
        self.0.lock().unwrap().remove(key);
    }
}

/// Someone who is signed in, possibly without belonging to any organization.
#[derive(Clone)]
pub struct Session {
    pub id: String,
    pub email: String,
    pub token: String,
}

#[derive(Clone, Default)]
pub struct User {
    pub id: String,
    pub email: String,
    pub token: String,
    pub org_id: String,
    pub role: String,
    pub orgs: Vec<(String, String)>,
    /// Whether this is the first organization or its owner. Others may be anybody, because any admin
    /// can create an organization and become its owner.
    pub first: bool,
    /// Whether the machine OpenDeploy itself runs on can be used.
    pub local: bool,
    /// The address of the page that was asked for.
    pub path: String,
    /// What the organization still asks of this sign-in.
    pub block: Option<&'static str>,
}

fn session_token(headers: &HeaderMap) -> Option<String> {
    cookie(headers, COOKIE)
}

pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(name)?.strip_prefix('='))
        .map(str::to_string)
}

impl FromRequestParts<App> for Session {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> AppResult<Self> {
        if !reads(&parts.method) && !same_origin(&parts.headers) {
            return Err(AppError::Forbidden("Cross-site request rejected."));
        }
        Self::find(app, &parts.headers)
            .await?
            .ok_or(AppError::LoginRequired)
    }
}

impl Session {
    pub async fn find(app: &App, headers: &HeaderMap) -> AppResult<Option<Self>> {
        let Some(token) = session_token(headers) else {
            return Ok(None);
        };
        let row = sqlx::query(
            r#"select u.id, u.email from session s join "user" u on u.id = s.user_id
               where s.token = $1 and s.expires_at > (now() at time zone 'utc')
                 and coalesce(u.banned, false) = false"#,
        )
        .bind(&token)
        .fetch_optional(&app.pool)
        .await?;
        Ok(row.map(|row| Session {
            id: row.get(0),
            email: row.get(1),
            token,
        }))
    }
}

impl FromRequestParts<App> for User {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> AppResult<Self> {
        let session = Session::from_request_parts(parts, app).await?;
        let user = User::load(app, session, None).await?;
        Ok(User {
            path: parts.uri.path().into(),
            ..user
        })
    }
}

impl User {
    /// Loads the active organization, or the one in `only` for an API key, which is bound to it.
    pub async fn load(app: &App, session: Session, only: Option<&str>) -> AppResult<Self> {
        let user = Self::load_blocked(app, session, only).await?;
        match user.block {
            Some(reason) => Err(AppError::Forbidden(reason)),
            None => Ok(user),
        }
    }

    /// Also answers for someone the organization holds back; the caller has to look at `block`.
    pub async fn load_blocked(app: &App, session: Session, only: Option<&str>) -> AppResult<Self> {
        let memberships = sqlx::query(
            r#"select o.id, o.name, m.role from member m
               join organization o on o.id = m.organization_id
               where m.user_id = $1 and ($3::text is null or o.id = $3)
               order by o.id = (select active_organization_id from session where token = $2) desc nulls last,
                 m.is_default desc, m.created_at desc"#,
        )
        .bind(&session.id)
        .bind(&session.token)
        .bind(only)
        .fetch_all(&app.pool)
        .await?;
        let current = memberships.first().ok_or(AppError::Forbidden(
            "Your account is not in any organization. Open your invitation link to join one.",
        ))?;
        let org_id: String = current.get(0);

        let first =
            sqlx::query("select id, owner_id from organization order by created_at, id limit 1")
                .fetch_one(&app.pool)
                .await?;
        let mut orgs: Vec<(String, String)> =
            memberships.iter().map(|m| (m.get(0), m.get(1))).collect();
        orgs.sort_by(|a, b| a.1.cmp(&b.1));
        let block = crate::sign_in::block(app, &session.id, &org_id, &session.token).await?;
        let first = first.get::<String, _>(0) == org_id || first.get::<String, _>(1) == session.id;
        Ok(User {
            first,
            local: first && crate::exec::has_machine(),
            role: current.get(2),
            orgs,
            org_id,
            id: session.id,
            email: session.email,
            token: session.token,
            path: String::new(),
            block,
        })
    }
}

pub async fn is_signed_in(app: &App, token: &str) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        r#"select exists (select 1 from session s join "user" u on u.id = s.user_id
             where s.token = $1 and s.expires_at > now() at time zone 'utc' and coalesce(u.banned, false) = false)"#,
    )
    .bind(token)
    .fetch_one(&app.pool)
    .await?)
}

fn reads(method: &Method) -> bool {
    method == Method::GET || method == Method::HEAD
}

pub fn same_origin(headers: &HeaderMap) -> bool {
    let text = |name: header::HeaderName| headers.get(name).and_then(|v| v.to_str().ok());
    let origin = text(header::ORIGIN)
        .and_then(|o| o.split_once("://"))
        .map(|(_, h)| h);
    origin.is_some() && origin == text(header::HOST)
}

/// Rejects cross-site form posts and adds security headers. Addresses under `/api/` also serve
/// programs, which send no origin. Those that look at a cookie check it where they read the session.
pub async fn guard(request: Request, next: Next) -> Response {
    if !reads(request.method())
        && !request.uri().path().starts_with("/api/")
        && !same_origin(request.headers())
    {
        return (StatusCode::FORBIDDEN, "Cross-site request rejected").into_response();
    }
    let mut response = match *request.method() {
        Method::GET if crate::spa::is_page(&request) => crate::spa::page(request.uri()),
        Method::GET | Method::HEAD => crate::servers::looking(next.run(request)).await,
        _ => next.run(request).await,
    };
    let headers = response.headers_mut();
    for (name, value) in [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "same-origin"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static(
            "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ));
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    response
}

pub async fn has_owner(app: &App) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar("select exists(select 1 from member where role = 'owner')")
            .fetch_one(&app.pool)
            .await?,
    )
}

pub async fn hash_password(password: String) -> AppResult<String> {
    // bcrypt ignores everything after 72 bytes.
    if password.len() < 8 || password.len() > 72 {
        return bad("The password must be between 8 and 72 characters.");
    }
    Ok(
        tokio::task::spawn_blocking(move || bcrypt::hash(password, 10))
            .await
            .context("hashing task failed")?
            .context("could not hash the password")?,
    )
}

/// Asks for the password again before a change to the account itself.
pub async fn confirm_password(app: &App, user: &User, password: String) -> AppResult<()> {
    let key = (ANYWHERE, format!("account:{}", user.id));
    let hash: Option<String> = sqlx::query_scalar(
        "select password from account where user_id = $1 and provider_id = 'credential' and password is not null",
    )
    .bind(&user.id)
    .fetch_optional(&app.pool)
    .await?;
    let Some(hash) = hash else {
        return bad("This account has no password, so it cannot be changed here.");
    };
    if !app.logins.attempt(&key, MAX_GUESSES) {
        return bad("Too many failed attempts. Try again in 15 minutes.");
    }
    let valid =
        tokio::task::spawn_blocking(move || bcrypt::verify(password, &hash).unwrap_or(false))
            .await
            .context("password check failed")?;
    if !valid {
        return bad("Your current password is wrong.");
    }
    app.logins.clear(&key);
    Ok(())
}

pub async fn insert_user(
    tx: &mut PgConnection,
    name: &str,
    email: &str,
    hash: String,
) -> AppResult<String> {
    let id = random(32);
    sqlx::query(
        r#"insert into "user" (id, "firstName", "createdAt",
             email, email_verified, updated_at, created_at)
           values ($1, $2, $3, $4, true, now() at time zone 'utc', now() at time zone 'utc')"#,
    )
    .bind(&id)
    .bind(name)
    .bind(now_iso())
    .bind(email)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at)
         values ($1, $2, 'credential', $2, $3, now() at time zone 'utc', now() at time zone 'utc')",
    )
    .bind(random(32))
    .bind(&id)
    .bind(hash)
    .execute(tx)
    .await?;
    Ok(id)
}

#[derive(Deserialize)]
pub struct SetupInput {
    name: String,
    email: String,
    password: String,
    #[serde(default)]
    confirm_password: String,
}

pub async fn setup_form(State(app): State<App>) -> AppResult<Response> {
    if has_owner(&app).await? {
        return Ok(Redirect::to("/login").into_response());
    }
    Ok(ui::bare_page(
        "Setup the server",
        html! {
            p.muted { "Enter your email and password to setup the server" }
            form method="post" action="/setup" {
                label { "First Name" input name="name" required autocomplete="name" placeholder="John"; }
                label { "Email" input name="email" type="email" required autocomplete="username" placeholder="you@example.com"; }
                label { "Password" input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="Password"; }
                label { "Confirm password" input name="confirm_password" type="password" required minlength="8" autocomplete="new-password" placeholder="Password"; }
                button { "Register" }
            }
        },
    )
    .into_response())
}

pub async fn setup(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<SetupInput>,
) -> AppResult<Response> {
    if input.password != input.confirm_password {
        return bad("The passwords do not match.");
    }
    let user_id = create_owner(
        &app,
        NewOwner {
            name: input.name,
            last_name: String::new(),
            email: input.email,
            password: input.password,
        },
    )
    .await?;
    start_session(&app, &headers, &user_id, "/").await
}

pub struct NewOwner {
    pub name: String,
    pub last_name: String,
    pub email: String,
    pub password: String,
}

/// Creates the first account and returns its id.
pub async fn create_owner(app: &App, input: NewOwner) -> AppResult<String> {
    may_claim(STARTED.elapsed())?;
    let email = input.email.trim().to_lowercase();
    if !email.contains('@') || input.name.trim().is_empty() {
        return bad("Enter your name and a valid email address.");
    }
    let hash = hash_password(input.password).await?;
    let org_id = random(21);
    let mut tx = app.pool.begin().await?;
    sqlx::query("select pg_advisory_xact_lock(724002)")
        .execute(&mut *tx)
        .await?;
    let taken: bool =
        sqlx::query_scalar("select exists(select 1 from member where role = 'owner')")
            .fetch_one(&mut *tx)
            .await?;
    if taken {
        return bad("The owner account already exists.");
    }
    let user_id = insert_user(&mut tx, input.name.trim(), &email, hash).await?;
    set_last_name(&mut tx, &user_id, &input.last_name).await?;
    crate::orgs::insert(&mut tx, &org_id, "My Organization", &user_id, true).await?;
    // The column defaults to on. Deleting images every night should be the owner's own choice.
    sqlx::query(r#"update "webServerSettings" set "enableDockerCleanup" = false"#)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"insert into "webServerSettings" (id, "enableDockerCleanup")
           select $1, false where not exists (select 1 from "webServerSettings")"#,
    )
    .bind(random(21))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let owner = Actor {
        user: User {
            id: user_id.clone(),
            email,
            org_id,
            role: "owner".into(),
            first: true,
            local: true,
            ..Default::default()
        },
        limits: None,
    };
    if crate::setup::may_change_this_machine() {
        tokio::spawn(crate::setup::first_steps(app.clone(), owner));
    }
    Ok(user_id)
}

pub async fn set_last_name(tx: &mut PgConnection, user: &str, name: &str) -> AppResult<()> {
    sqlx::query(r#"update "user" set "lastName" = $1 where id = $2"#)
        .bind(name.trim())
        .bind(user)
        .execute(tx)
        .await?;
    Ok(())
}

#[derive(Deserialize)]
pub struct LoginInput {
    email: String,
    password: String,
    #[serde(default)]
    invitation: String,
}

/// Where to go after signing in.
pub fn landing(invitation: &str) -> String {
    if is_docker_name(invitation) {
        format!("/invitation?token={invitation}")
    } else {
        "/".into()
    }
}

fn login_page(error: Option<&str>, invitation: &str) -> maud::Html {
    ui::bare_page(
        "Sign in",
        html! {
            p.muted { "Enter your email and password to sign in" }
            @if let Some(e) = error { p.error role="alert" { (e) } }
            form method="post" action="/login" {
                @if !invitation.is_empty() { input type="hidden" name="invitation" value=(invitation); }
                label { "Email" input name="email" type="email" required autocomplete="username" placeholder="john@example.com"; }
                label { "Password" input name="password" type="password" required autocomplete="current-password" placeholder="Enter your password"; }
                button { "Login" }
            }
            form method="post" action="/login/passkey/start" data-passkey="use" data-invitation=(invitation) hidden {
                p.error role="alert" hidden {}
                button { (ui::icon("fingerprint")) "Sign in with Passkey" }
            }
            @if !invitation.is_empty() {
                p { a href=(format!("/invitation?token={invitation}")) { "Back to your invitation" } }
            } @else {
                p.muted { "New here? Ask a workspace administrator for an invitation." }
            }
        },
    )
}

/// Behind Traefik every visitor arrives from a Docker address, so the limiter would treat them as
/// one. The last forwarded address is the one Traefik itself added.
pub fn client_ip(peer: IpAddr, headers: &HeaderMap) -> IpAddr {
    let proxied = match peer {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_loopback(),
    };
    headers
        .get_all("x-forwarded-for")
        .iter()
        .next_back()
        .filter(|_| proxied)
        .and_then(|v| v.to_str().ok()?.rsplit(',').next()?.trim().parse().ok())
        .unwrap_or(peer)
}

const ANYWHERE: IpAddr = IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED);

/// A home or a server usually has a whole /64 of IPv6 addresses to itself.
fn neighbourhood(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(ip) => IpAddr::V6((u128::from(ip) >> 64 << 64).into()),
        ip => ip,
    }
}

fn known_cookie(user: &str) -> String {
    let name = hex::encode(Sha256::digest(user));
    format!("{KNOWN}_{}", &name[..16])
}

/// The mark of a browser in which this account was signed in before.
fn known_browser(headers: &HeaderMap, user: &str) -> Option<String> {
    let value = cookie(headers, &known_cookie(user))?;
    let (browser, signature) = value.split_once('.')?;
    crypto::is_signed("known-browser", &format!("{user}:{browser}"), signature)
        .then(|| browser.to_string())
}

pub enum Login {
    Good { user: String, two_factor: bool },
    Wrong,
    Blocked,
}

impl Login {
    pub const WRONG: &str = "The email or password is wrong.";
    pub const BLOCKED: &str = "Too many wrong passwords for this account. Wait 15 minutes, use a passkey, or sign in from a browser that you have used here before.";
}

pub async fn login(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Form(input): Form<LoginInput>,
) -> AppResult<Response> {
    let refuse = |status, text| {
        let page = login_page(Some(text), &input.invitation);
        Ok((status, page).into_response())
    };
    let ip = client_ip(peer.ip(), &headers);
    match check_login(&app, ip, &headers, &input.email, input.password).await? {
        Login::Blocked => refuse(StatusCode::TOO_MANY_REQUESTS, Login::BLOCKED),
        Login::Wrong => refuse(StatusCode::UNAUTHORIZED, Login::WRONG),
        Login::Good { user, two_factor } => {
            let next = landing(&input.invitation);
            if two_factor {
                return Ok(two_factor::challenge(&app, &headers, user, next));
            }
            start_session(&app, &headers, &user, &next).await
        }
    }
}

/// Strangers share the tries for an account, so a thousand computers get no more of them than one.
/// A browser that the account was used in has its own, or anyone could lock the owner out.
pub async fn check_login(
    app: &App,
    ip: IpAddr,
    headers: &HeaderMap,
    email: &str,
    password: String,
) -> AppResult<Login> {
    let email = email.trim().to_lowercase();
    let row = sqlx::query(
        r#"select u.id, a.password, coalesce(u.two_factor_enabled, false)
           from "user" u join account a on a.user_id = u.id and a.provider_id = 'credential'
           where lower(u.email) = $1 and a.password is not null"#,
    )
    .bind(&email)
    .fetch_optional(&app.pool)
    .await?;
    let known = row
        .as_ref()
        .and_then(|r| known_browser(headers, r.get::<&str, _>(0)));
    let keys = match known {
        Some(browser) => vec![((ANYWHERE, format!("browser:{browser}")), MAX_GUESSES)],
        None => vec![
            (
                (neighbourhood(ip), "login".to_string()),
                MAX_GUESSES_OF_ADDRESS,
            ),
            ((ANYWHERE, format!("login:{email}")), MAX_GUESSES),
        ],
    };
    if !keys
        .iter()
        .all(|(key, most)| app.logins.attempt(key, *most))
    {
        tracing::warn!("a sign-in from {ip} was refused after too many wrong passwords");
        return Ok(Login::Blocked);
    }
    // Unknown addresses still pay for one bcrypt check, so timing does not reveal them.
    let hash = row
        .as_ref()
        .map_or_else(|| DUMMY_HASH.clone(), |r| r.get(1));
    let valid =
        tokio::task::spawn_blocking(move || bcrypt::verify(password, &hash).unwrap_or(false))
            .await
            .context("password check failed")?;
    let Some(row) = row.filter(|_| valid) else {
        return Ok(Login::Wrong);
    };
    for (key, _) in &keys {
        app.logins.forgive(key);
    }
    Ok(Login::Good {
        user: row.get(0),
        two_factor: row.get(2),
    })
}

pub fn set_cookie(headers: &HeaderMap, name: &str, value: &str, seconds: u32) -> String {
    let https = headers
        .get("x-forwarded-proto")
        .is_some_and(|v| v.as_bytes() == b"https");
    format!(
        "{name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={seconds}{}",
        if https { "; Secure" } else { "" }
    )
}

pub async fn start_session(
    app: &App,
    headers: &HeaderMap,
    user_id: &str,
    next: &str,
) -> AppResult<Response> {
    start_session_by(app, headers, user_id, next, None).await
}

pub async fn start_session_by(
    app: &App,
    headers: &HeaderMap,
    user_id: &str,
    next: &str,
    method: Option<&str>,
) -> AppResult<Response> {
    let token = random(48);
    sqlx::query(
        "insert into session (id, token, user_id, user_agent, expires_at, created_at, updated_at, active_organization_id, auth_method)
         values ($1, $2, $3, $4, now() at time zone 'utc' + interval '3 days',
                 now() at time zone 'utc', now() at time zone 'utc',
                 (select organization_id from member where user_id = $3
                  order by is_default desc, created_at desc limit 1), $5)",
    )
    .bind(random(32))
    .bind(&token)
    .bind(user_id)
    .bind(headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()))
    .bind(method)
    .execute(&app.pool)
    .await?;
    let mut cookies = vec![set_cookie(headers, COOKIE, &token, 259_200)];
    let browser = known_browser(headers, user_id).unwrap_or_else(|| random(32));
    if let Some(signature) = crypto::sign("known-browser", &format!("{user_id}:{browser}")) {
        let value = format!("{browser}.{signature}");
        let name = known_cookie(user_id);
        cookies.push(set_cookie(headers, &name, &value, KNOWN_SECONDS));
    }
    let cookies = AppendHeaders(cookies.into_iter().map(|c| (header::SET_COOKIE, c)));
    Ok((cookies, Redirect::to(next)).into_response())
}

pub async fn logout(State(app): State<App>, user: Session) -> AppResult<Response> {
    sqlx::query("delete from session where token = $1")
        .bind(&user.token)
        .execute(&app.pool)
        .await?;
    let cookie = format!("{COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    Ok(([(header::SET_COOKIE, cookie)], Redirect::to("/")).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_forgotten_panel_does_not_wait_for_a_stranger() {
        assert!(may_claim(Duration::from_secs(59 * 60)).is_ok());
        assert!(may_claim(Duration::from_secs(61 * 60)).is_err());
    }

    #[test]
    fn many_computers_share_the_tries_for_an_account() {
        let logins = LoginLimiter::default();
        let account = (ANYWHERE, "login:owner@example.com".to_string());
        let allowed = (0..100).filter(|_| logins.attempt(&account, MAX_GUESSES));
        assert_eq!(allowed.count(), MAX_GUESSES);
        let other = (ANYWHERE, "login:other@example.com".to_string());
        assert!(logins.attempt(&other, MAX_GUESSES));
        logins.forgive(&account);
        assert!(logins.attempt(&account, MAX_GUESSES));
        assert!(!logins.attempt(&account, MAX_GUESSES));
    }

    #[test]
    fn addresses_of_one_home_count_together() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(
            neighbourhood(ip("2001:db8:1:2:3:4:5:6")),
            neighbourhood(ip("2001:db8:1:2::9"))
        );
        assert_ne!(
            neighbourhood(ip("2001:db8:1:2::1")),
            neighbourhood(ip("2001:db8:1:3::1"))
        );
        assert_eq!(neighbourhood(ip("203.0.113.9")), ip("203.0.113.9"));
    }

    #[test]
    fn forwarded_addresses_count_only_from_a_proxy() {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "1.1.1.1, 203.0.113.9".parse().unwrap());
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(client_ip(ip("172.18.0.2"), &headers), ip("203.0.113.9"));
        assert_eq!(client_ip(ip("198.51.100.4"), &headers), ip("198.51.100.4"));
        assert_eq!(
            client_ip(ip("172.18.0.2"), &HeaderMap::new()),
            ip("172.18.0.2")
        );
    }
}
