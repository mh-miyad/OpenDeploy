//! The WebSockets of the interface: logs, terminals and the subscriptions of tRPC.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, Uri};
use axum::response::Response;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

use super::writes::{self, Outcome};
use super::{Caller, caller, check_sensitive, failure, shape, unpack};
use crate::access::Actor;
use crate::api::{self, Input};
use crate::auth::same_origin;
use crate::error::{AppError, AppResult, bad};
use crate::exec::{Event, Feed, Session, Target, as_root};
use crate::util::{is_docker_name, quote, random};
use crate::{App, databases, jobs, servers, swarm, terminal};

const PAUSE: Duration = Duration::from_millis(400);

/// Someone who keeps a connection open. What they may do is loaded again from time to time.
struct Present {
    actor: Actor,
    checked: Instant,
}

impl Present {
    fn new(actor: Actor) -> Self {
        Self {
            actor,
            checked: Instant::now(),
        }
    }

    async fn now(&mut self, app: &App) -> AppResult<&Actor> {
        if self.checked.elapsed() > terminal::RECHECK {
            self.actor = self.actor.again(app).await?;
            self.checked = Instant::now();
        }
        Ok(&self.actor)
    }
}

/// Why someone may keep a log or terminal open.
enum Reason {
    Docker,
    Service(String),
    Server(String),
}

impl Reason {
    fn holds(&self, actor: &Actor) -> bool {
        match self {
            Self::Docker => actor.may("docker"),
            Self::Service(id) => actor.sees_service(id),
            Self::Server(id) => actor.check(true, "/servers/{id}/terminal", id).is_ok(),
        }
    }
}

/// Browsers let any site open a WebSocket here with the visitor's cookies.
async fn visitor(app: &App, headers: &HeaderMap) -> AppResult<Caller> {
    if !same_origin(headers) {
        return Err(AppError::Forbidden("Cross-site request rejected."));
    }
    let caller = caller(app, headers).await?;
    if let Ok(actor) = &caller.actor {
        super::held_back(actor)?;
    }
    Ok(caller)
}

async fn refuse(mut socket: WebSocket, text: &str) {
    // A close reason may have at most 123 bytes.
    let reason: String = text.chars().take(40).collect();
    let _ = socket
        .send(Message::Text(format!("{text}\r\n").into()))
        .await;
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code: 4003,
            reason: reason.into(),
        })))
        .await;
}

/// Opens the socket and shows a refusal inside it, because browsers hide the answer otherwise.
fn open<F, Fut>(upgrade: WebSocketUpgrade, ready: AppResult<F>) -> Response
where
    F: FnOnce(WebSocket) -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    upgrade.on_upgrade(move |socket| async move {
        match ready {
            Ok(work) => work(socket).await,
            Err(e) => refuse(socket, &jobs::describe(e)).await,
        }
    })
}

pub async fn sandbox_exec(
    State(app): State<App>,
    headers: HeaderMap,
    uri: Uri,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ready = async {
        let actor = visitor(&app, &headers).await?.actor?;
        let query: HashMap<String, String> =
            serde_urlencoded::from_str(uri.query().unwrap_or("")).unwrap_or_default();
        let id = query.get("sandboxId").cloned().unwrap_or_default();
        crate::sandbox::for_console(&app, &actor, &id).await?;
        Ok(move |socket| sandbox_console(app, headers, id, socket))
    }
    .await;
    open(upgrade, ready)
}

async fn sandbox_console(app: App, headers: HeaderMap, id: String, mut socket: WebSocket) {
    let send = |message: serde_json::Value| Message::Text(message.to_string().into());
    let ready = serde_json::json!({"type": "ready", "sandboxId": id});
    if socket.send(send(ready)).await.is_err() {
        return;
    }
    while let Some(Ok(message)) = socket.recv().await {
        let Message::Text(message) = message else {
            continue;
        };
        let (live, mut output) = tokio::sync::mpsc::channel(16);
        let work = async {
            // Moves the sender in, so that the output ends with the command.
            let live = live;
            let mut input: serde_json::Map<String, serde_json::Value> =
                serde_json::from_str(message.as_str())
                    .map_err(|_| crate::error::AppError::BadRequest("Invalid message".into()))?;
            if input.remove("type").is_none_or(|t| t != "exec") {
                return bad("Invalid message");
            }
            let request = crate::sandbox::ExecRequest::of(&crate::api::Input::new(input))?;
            // The session or the rights may have ended since the console was opened.
            let actor = visitor(&app, &headers).await?.actor?;
            let row = crate::sandbox::for_console(&app, &actor, &id).await?;
            crate::sandbox::run(&app, &actor, &row, request, Some(&live)).await
        };
        let forward = async {
            while let Some((error, data)) = output.recv().await {
                let kind = if error { "stderr" } else { "stdout" };
                let piece = serde_json::json!({"type": kind, "data": data});
                if socket.send(send(piece)).await.is_err() {
                    break;
                }
            }
            drop(output);
        };
        let (done, ()) = tokio::join!(work, forward);
        let end = match done {
            Ok(out) => {
                serde_json::json!({"type": "exit", "exitCode": out.exit_code, "timedOut": out.timed_out})
            }
            Err(e) => serde_json::json!({"type": "error", "message": jobs::describe(e)}),
        };
        if socket.send(send(end)).await.is_err() {
            return;
        }
    }
}

/// `Uri` instead of `Query`, because the interface does not encode the path of the log.
pub async fn deployment(
    State(app): State<App>,
    headers: HeaderMap,
    uri: Uri,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ready = async {
        let actor = visitor(&app, &headers).await?.actor?;
        let query: HashMap<String, String> =
            serde_urlencoded::from_str(uri.query().unwrap_or("")).unwrap_or_default();
        let path = query.get("logPath").map_or("", String::as_str);
        let Some(job) = path.strip_prefix("job:").map(str::to_string) else {
            return bad(
                "The log of this deployment was written by another version and is not here.",
            );
        };
        jobs::load(&app, &actor, &job).await?;
        Ok(move |socket| follow(app, actor, job, socket))
    }
    .await;
    open(upgrade, ready)
}

async fn follow(app: App, actor: Actor, job: String, mut socket: WebSocket) {
    let mut present = Present::new(actor);
    let mut from = 0;
    loop {
        let Ok(actor) = present.now(&app).await else {
            break;
        };
        let Ok((text, next, status)) = jobs::since(&app, actor, &job, from).await else {
            break;
        };
        from = next;
        if !text.is_empty() && socket.send(Message::Text(text.into())).await.is_err() {
            return;
        }
        if status != "running" {
            break;
        }
        tokio::select! {
            () = tokio::time::sleep(PAUSE) => {}
            message = socket.recv() => match message {
                Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                _ => {}
            },
        }
    }
    let _ = socket.send(Message::Close(None)).await;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    #[serde(default)]
    container_id: String,
    #[serde(default)]
    server_id: String,
    #[serde(default)]
    service_id: String,
    #[serde(default)]
    tail: String,
    #[serde(default)]
    since: String,
    #[serde(default)]
    search: String,
    #[serde(default)]
    run_type: String,
    #[serde(default)]
    active_way: String,
    cols: Option<u16>,
    rows: Option<u16>,
}

impl Container {
    fn server(&self) -> &str {
        match self.server_id.as_str() {
            "" | "undefined" | "null" => "local",
            id => id,
        }
    }

    /// The machine of the container, for someone who may use Docker there or the service it runs.
    async fn reach(&self, app: &App, actor: &Actor) -> AppResult<(Target, Reason)> {
        if !is_docker_name(&self.container_id) {
            return bad("That is not a valid container.");
        }
        let server = self.server();
        let service = match self.service_id.as_str() {
            "" | "undefined" | "null" => None,
            id => Some(id),
        };
        if actor.may("docker") {
            let (_, target) = servers::open(app, actor, server).await?;
            return Ok((target, Reason::Docker));
        }
        let Some(service) = service.filter(|id| actor.sees_service(id)) else {
            return Err(AppError::Forbidden(
                "You do not have access to this container.",
            ));
        };
        let mut found = None;
        for (_, t, _) in &shape::SERVICES {
            if let Ok(s) = swarm::load(app, actor, t.name, service).await {
                found = Some(s);
                break;
            }
        }
        let s = found.ok_or(AppError::NotFound)?;
        if s.server_id() != server {
            return Err(AppError::NotFound);
        }
        let (_, target) = servers::reach(app, actor, server).await?;
        let labels = target
            .root(&format!(
                "docker inspect --format '{{{{json .Config.Labels}}}}' {} 2>/dev/null || \
                 docker service inspect --format '{{{{json .Spec.Labels}}}} {{{{.Spec.Name}}}}' {0}",
                quote(&self.container_id)
            ))
            .await?
            .ok()?;
        if !belongs(&labels, s.app_name()?) {
            return Err(AppError::Forbidden(
                "You do not have access to this container.",
            ));
        }
        Ok((target, Reason::Service(service.into())))
    }
}

/// Whether Docker started the container, or runs the service, for the given application.
fn belongs(inspected: &str, app_name: &str) -> bool {
    let (labels, name) = match inspected.trim().rsplit_once("} ") {
        Some((labels, name)) => (format!("{labels}}}"), name),
        None => (inspected.trim().to_string(), ""),
    };
    let labels: Value = serde_json::from_str(&labels).unwrap_or_default();
    if app_name.is_empty() {
        return false;
    }
    name == app_name
        || [
            "com.docker.swarm.service.name",
            "com.docker.compose.project",
            "com.docker.stack.namespace",
        ]
        .iter()
        .any(|label| labels[*label] == app_name)
}

fn log_command(q: &Container) -> AppResult<String> {
    let tail = match q.tail.as_str() {
        "" => 100,
        text => text
            .parse::<u32>()
            .ok()
            .filter(|n| *n <= 10_000)
            .ok_or_else(|| AppError::BadRequest("That number of lines is not valid.".into()))?,
    };
    let since = match q.since.as_str() {
        "" | "all" => String::new(),
        text if text.len() < 10
            && text.ends_with(['s', 'm', 'h', 'd'])
            && text[..text.len() - 1].bytes().all(|b| b.is_ascii_digit()) =>
        {
            // Docker does not know days.
            match text.strip_suffix('d').and_then(|d| d.parse::<u32>().ok()) {
                Some(days) => format!("--since {}h ", days * 24),
                None => format!("--since {text} "),
            }
        }
        _ => return bad("That time span is not valid."),
    };
    let what = if q.run_type == "swarm" {
        "service logs --raw"
    } else {
        "container logs"
    };
    let mut command = format!(
        "docker {what} --timestamps --tail {tail} {since}--follow {} 2>&1",
        quote(&q.container_id)
    );
    if !q.search.is_empty() {
        command.push_str(&format!(
            " | grep --line-buffered -iF -- {}",
            quote(&q.search)
        ));
    }
    Ok(command)
}

pub async fn container_logs(
    State(app): State<App>,
    headers: HeaderMap,
    Query(q): Query<Container>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ready = async {
        let actor = visitor(&app, &headers).await?.actor?;
        let command = log_command(&q)?;
        let (target, reason) = q.reach(&app, &actor).await?;
        Ok(move |socket| async move {
            // A terminal hangs up the command when the visitor leaves, even one that waits for output.
            match target.start(&as_root(&command), Some((400, 50))).await {
                Ok(session) => relay(&app, &actor, &reason, socket, session, false).await,
                Err(e) => refuse(socket, &jobs::describe(e)).await,
            }
        })
    }
    .await;
    open(upgrade, ready)
}

pub async fn container_terminal(
    State(app): State<App>,
    headers: HeaderMap,
    Query(q): Query<Container>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ready = async {
        let actor = visitor(&app, &headers).await?.actor?;
        if !matches!(
            q.active_way.as_str(),
            "" | "sh" | "bash" | "/bin/sh" | "/bin/bash" | "ash" | "zsh"
        ) {
            return bad("That shell is not known.");
        }
        let (target, reason) = q.reach(&app, &actor).await?;
        let size = terminal::size(q.cols.unwrap_or(80), q.rows.unwrap_or(24));
        Ok(move |socket| async move {
            let mark = random(16);
            let command = terminal::command(&q.container_id, &mark);
            match target.start(&command, Some(size)).await {
                Ok(session) => {
                    tracing::info!("{} opened a terminal in {}", actor.email, q.container_id);
                    relay(&app, &actor, &reason, socket, session, true).await;
                    let _ = target
                        .user(&terminal::hang_up(&q.container_id, &mark))
                        .await;
                }
                Err(e) => refuse(socket, &jobs::describe(e)).await,
            }
        })
    }
    .await;
    open(upgrade, ready)
}

pub async fn server_terminal(
    State(app): State<App>,
    headers: HeaderMap,
    Query(q): Query<Container>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ready = async {
        let actor = visitor(&app, &headers).await?.actor?;
        let server = q.server().to_string();
        actor.check(true, "/servers/{id}/terminal", &server)?;
        let (view, target) = servers::open(&app, &actor, &server).await?;
        view.changeable()?;
        if terminal::guarded(&app, &actor, &server).await? && !terminal::enter(&actor, &server) {
            return bad("Enter a new authenticator code to open a terminal.");
        }
        let size = terminal::size(q.cols.unwrap_or(80), q.rows.unwrap_or(24));
        Ok(move |socket| async move {
            match target.start(&terminal::command("", ""), Some(size)).await {
                Ok(session) => {
                    tracing::info!("{} opened a terminal on {}", actor.email, view.name);
                    let reason = Reason::Server(server);
                    relay(&app, &actor, &reason, socket, session, true).await;
                }
                Err(e) => refuse(socket, &jobs::describe(e)).await,
            }
        })
    }
    .await;
    open(upgrade, ready)
}

fn resize(text: &str) -> Option<Feed> {
    let value: Value = serde_json::from_str(text).ok()?;
    if value["type"] != "resize" {
        return None;
    }
    let side = |name: &str| u16::try_from(value[name].as_u64()?).ok();
    let (cols, rows) = terminal::size(side("cols")?, side("rows")?);
    Some(Feed::Resize(cols, rows))
}

/// Passes output to the browser and, for a terminal, what is typed back to the command.
async fn relay(
    app: &App,
    actor: &Actor,
    reason: &Reason,
    mut socket: WebSocket,
    session: Session,
    typed: bool,
) {
    let Session { input, mut output } = session;
    let mut recheck = tokio::time::interval(terminal::RECHECK);
    let mut waiting: Option<Feed> = None;
    let mut rest = Vec::new();
    loop {
        tokio::select! {
            permit = input.reserve(), if waiting.is_some() => match (permit, waiting.take()) {
                (Ok(permit), Some(feed)) => permit.send(feed),
                _ => break,
            },
            message = socket.recv(), if waiting.is_none() => match message {
                Some(Ok(Message::Text(text))) if typed => {
                    waiting = Some(resize(&text).unwrap_or_else(|| Feed::Data(text.into())));
                }
                Some(Ok(Message::Binary(data))) if typed => waiting = Some(Feed::Data(data)),
                Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                Some(Ok(_)) => {}
            },
            event = output.recv() => match event {
                Some(Event::Data(data) | Event::Error(data)) => {
                    let message = if typed {
                        Message::Binary(data)
                    } else {
                        rest.extend_from_slice(&data);
                        Message::Text(whole_characters(&mut rest).into())
                    };
                    if socket.send(message).await.is_err() {
                        return;
                    }
                }
                Some(Event::Exit(code)) if typed => {
                    let text = format!("\r\nThe terminal ended with exit code {code}.\r\n");
                    let _ = socket.send(Message::Text(text.into())).await;
                    break;
                }
                _ => break,
            },
            _ = recheck.tick() => {
                if !actor.again(app).await.is_ok_and(|now| reason.holds(&now)) {
                    refuse(socket, "You are signed out or no longer have access.").await;
                    return;
                }
                if socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    return;
                }
            }
        }
    }
    let _ = socket.send(Message::Close(None)).await;
}

/// Takes the text out of `bytes` and leaves a character that is not complete yet.
fn whole_characters(bytes: &mut Vec<u8>) -> String {
    let end = match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        Err(_) => bytes.len(),
    };
    let rest = bytes.split_off(end);
    let text = String::from_utf8_lossy(bytes).into_owned();
    *bytes = rest;
    text
}

/// The connection for all subscriptions of one browser tab.
pub async fn subscriptions(
    State(app): State<App>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ready = async {
        let actor = visitor(&app, &headers).await?.actor?;
        Ok(move |socket| serve(app, actor, socket))
    }
    .await;
    open(upgrade, ready)
}

async fn serve(app: App, mut actor: Actor, mut socket: WebSocket) {
    let (send, mut messages) = mpsc::channel::<Value>(64);
    let mut running: HashMap<String, AbortHandle> = HashMap::new();
    let mut recheck = tokio::time::interval(terminal::RECHECK);
    loop {
        tokio::select! {
            Some(message) = messages.recv() => {
                if socket.send(Message::Text(message.to_string().into())).await.is_err() {
                    break;
                }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) if text.as_str() == "PING" => {
                    if socket.send(Message::Text("PONG".into())).await.is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) => {
                    let request: Value = serde_json::from_str(&text).unwrap_or_default();
                    let requests = match request {
                        Value::Array(list) => list,
                        one => vec![one],
                    };
                    actor = match actor.again(&app).await {
                        Ok(now) => now,
                        Err(_) => break,
                    };
                    for request in requests {
                        let id = request["id"].clone();
                        if let Some(old) = running.remove(&id.to_string()) {
                            old.abort();
                        }
                        if request["method"] != "subscription" {
                            continue;
                        }
                        let work = subscribe(app.clone(), actor.clone(), request, send.clone());
                        running.insert(id.to_string(), tokio::spawn(work).abort_handle());
                    }
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            // The browser connects again after a break and repeats its requests, which would start a
            // deployment twice. A database that is only busy must not cause that.
            _ = recheck.tick() => {
                if let Err(AppError::LoginRequired | AppError::Forbidden(_)) = actor.again(&app).await {
                    break;
                }
            }
        }
    }
    // The jobs go on; only nobody is told about them any more.
    for task in running.into_values() {
        task.abort();
    }
}

fn database_label(area: &str) -> &'static str {
    match area {
        "postgres" => "PostgreSQL",
        "mysql" => "MySQL",
        "mariadb" => "MariaDB",
        "mongo" => "MongoDB",
        "redis" => "Redis",
        _ => "libSQL",
    }
}

async fn active_database_job(app: &App, actor: &Actor, title: &str) -> AppResult<Option<String>> {
    let job_id: Option<String> = sqlx::query_scalar(
        "select id from opendeploy.job
         where organization_id = $1 and title = $2 and status = 'running'
         order by created_at desc limit 1",
    )
    .bind(&actor.org_id)
    .bind(title)
    .fetch_optional(&app.pool)
    .await?;
    match job_id {
        Some(id) if jobs::load(app, actor, &id).await.is_ok() => Ok(Some(id)),
        _ => Ok(None),
    }
}

async fn pull_update(app: &App, actor: &Actor, id: &Value, send: &mpsc::Sender<Value>) {
    let emit = |result: Value| {
        let message = json!({"id": id, "result": result});
        let send = send.clone();
        async move { send.send(message).await.is_ok() }
    };
    let (tx, mut rx) = mpsc::channel::<Value>(16);
    let forward = async {
        while let Some(event) = rx.recv().await {
            if !emit(json!({"type": "data", "data": {"json": event}})).await {
                break;
            }
        }
        drop(rx);
    };
    let (result, ()) = tokio::join!(crate::update::pull(app, actor, tx), forward);
    match result {
        Ok(version) => {
            let _ = emit(json!({
                "type": "data",
                "data": {"json": {"type": "done", "version": version}}
            }))
            .await;
            let _ = emit(json!({"type": "stopped"})).await;
        }
        Err(e @ (AppError::Forbidden(_) | AppError::LoginRequired)) => {
            let (_, error) = failure(e, "settings.pullUpdateImage");
            let _ = send.send(json!({"id": id, "error": error})).await;
        }
        Err(e) => {
            let _ = emit(json!({
                "type": "data",
                "data": {"json": {"type": "error", "message": jobs::describe(e)}}
            }))
            .await;
            let _ = emit(json!({"type": "stopped"})).await;
        }
    }
}

async fn subscribe(app: App, actor: Actor, mut request: Value, send: mpsc::Sender<Value>) {
    let id = request["id"].clone();
    let name = request["params"]["path"].as_str().unwrap_or("").to_string();
    let input = unpack(request["params"]["input"].take());
    let say = |result: Value| {
        let message = json!({"id": id, "result": result});
        let send = send.clone();
        async move { send.send(message).await.is_ok() }
    };
    say(json!({"type": "started"})).await;
    if name == "settings.pullUpdateImage" {
        pull_update(&app, &actor, &id, &send).await;
        return;
    }
    let data = |text: &str| json!({"type": "data", "data": {"json": text}});
    let finished = if name.contains("restore") {
        "Restore completed successfully!"
    } else {
        "Deployment completed successfully!"
    };
    let work = async {
        check_sensitive(&app, &actor, &name).await?;
        let input = match writes::subscription(&app, &actor, &name, input).await? {
            Outcome::Done(value) => return Ok(value),
            Outcome::Pass(input) => Input::new(input),
        };
        let name = match name.strip_suffix(".deployWithLogs") {
            Some(area) => format!("{area}.deploy"),
            None => name.clone(),
        };
        // Creating a database already starts it, so follow that deployment instead of starting a second one.
        if let Some(area @ ("postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql")) =
            name.strip_suffix(".deploy")
        {
            let service = input.text(&format!("{area}Id"));
            if swarm::is_busy(&app, &service) {
                api::allow(&actor, &name, &service, &input)?;
                let table = databases::Kind::parse(area)?.slug();
                let current = swarm::load(&app, &actor, table, &service).await?;
                let title = format!("Deploy {} {}", database_label(area), current.name());
                let mut noticed = false;
                while swarm::is_busy(&app, &service) && !send.is_closed() {
                    if let Some(job_id) = active_database_job(&app, &actor, &title).await? {
                        return Ok(json!({"jobId": job_id}));
                    }
                    if !noticed {
                        say(data(
                            "Waiting for the deployment already in progress to finish...",
                        ))
                        .await;
                        noticed = true;
                    }
                    tokio::time::sleep(PAUSE).await;
                }
                if send.is_closed() {
                    return Ok(Value::Null);
                }
                let after = swarm::load(&app, &actor, table, &service).await?;
                match after.text("applicationStatus") {
                    "done" => {
                        say(data(finished)).await;
                        return Ok(Value::Null);
                    }
                    "error" => {
                        say(data(
                            "Error: It did not succeed. Check Activity for the log.",
                        ))
                        .await;
                        return Ok(Value::Null);
                    }
                    _ => {}
                }
            }
        }
        api::call(app.clone(), actor.clone(), &name, input, None).await
    };
    let started: AppResult<Value> = work.await;
    let job = match started {
        Ok(answer) => answer["jobId"].as_str().map(str::to_string),
        Err(e) => {
            let (_, error) = failure(e, &name);
            let _ = send.send(json!({"id": id, "error": error})).await;
            return;
        }
    };
    let mut present = Present::new(actor);
    let mut from = 0;
    while let Some(job) = &job {
        let Ok(actor) = present.now(&app).await else {
            break;
        };
        let Ok((text, next, status)) = jobs::since(&app, actor, job, from).await else {
            break;
        };
        from = next;
        for line in text.lines() {
            // The interface takes a line that starts like this for the end of the work.
            if !say(data(line.trim_start_matches("Error:"))).await {
                return;
            }
        }
        match status.as_str() {
            "running" => tokio::time::sleep(PAUSE).await,
            "done" => {
                say(data(finished)).await;
                break;
            }
            _ => {
                say(data("Error: It did not succeed. The log above says why.")).await;
                break;
            }
        }
    }
    say(json!({"type": "stopped"})).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_character_may_arrive_in_two_parts() {
        let text = "বাং".as_bytes();
        let mut bytes = text[..4].to_vec();
        let mut all = whole_characters(&mut bytes);
        bytes.extend_from_slice(&text[4..]);
        all += &whole_characters(&mut bytes);
        assert_eq!(all, "বাং");
        assert!(bytes.is_empty());
        let mut broken = vec![b'a', 0xff, b'b'];
        assert_eq!(whole_characters(&mut broken), "a\u{fffd}b");
    }

    #[test]
    fn containers_belong_to_the_service_that_started_them() {
        let labels = r#"{"com.docker.swarm.service.name":"shop-x1"}"#;
        assert!(belongs(labels, "shop-x1"));
        assert!(!belongs(labels, "shop"));
        assert!(belongs(r#"{} shop-x1"#, "shop-x1"));
        assert!(!belongs("null", ""));
    }

    #[test]
    fn log_options_cannot_become_commands() {
        let q = |tail: &str, since: &str, search: &str| Container {
            container_id: "abc".into(),
            tail: tail.into(),
            since: since.into(),
            search: search.into(),
            server_id: String::new(),
            service_id: String::new(),
            run_type: String::new(),
            active_way: String::new(),
            cols: None,
            rows: None,
        };
        assert!(log_command(&q("5; id", "", "")).is_err());
        assert!(log_command(&q("5", "1h; id", "")).is_err());
        let command = log_command(&q("5", "2d", "it's")).unwrap();
        assert!(command.contains("--since 48h "));
        assert!(command.ends_with(&quote("it's")));
    }

    #[test]
    fn only_resize_messages_are_not_typed() {
        assert!(matches!(
            resize(r#"{"type":"resize","cols":100,"rows":30}"#),
            Some(Feed::Resize(100, 30))
        ));
        assert!(resize("ls").is_none());
        assert!(resize(r#"{"type":"other"}"#).is_none());
    }
}
