//! Sandboxes: throwaway containers with limits, no capabilities and no mounts. Each one ends by
//! itself: a script inside stops it when it is idle or old, also while OpenDeploy is not running.

use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::Row;
use tokio::sync::mpsc;

use crate::access::Actor;
use crate::api::Input;
use crate::error::{AppError, AppResult, bad};
use crate::exec::{Event, Input as Stdin, Target, as_root};
use crate::util::{is_image_ref, quote, random};
use crate::{App, crypto, runs, servers, swarm};

const LABEL: &str = "dokploy.sandbox";
const STATE: &str = "/.dokploy";
const EXEC_MARK: &str = "DOKPLOY_EXEC_ID";
const MAX_FILE: usize = 10 << 20;
const MAX_OUTPUT: usize = 1 << 20;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const INTERNAL: Duration = Duration::from_secs(15);

const TEMPLATES: [(&str, &str, &str, &[&str]); 11] = [
    (
        "base",
        "ubuntu:24.04",
        "Ubuntu 24.04 with a POSIX shell and coreutils",
        &[],
    ),
    (
        "alpine",
        "alpine:3.20",
        "Alpine 3.20, the smallest image (busybox)",
        &[],
    ),
    (
        "python",
        "python:3.13-slim",
        "Python 3.13 (pip available)",
        &[],
    ),
    ("node", "node:22-slim", "Node.js 22 (npm available)", &[]),
    (
        "bun",
        "oven/bun:1",
        "Bun 1.x runtime and package manager",
        &[],
    ),
    (
        "deno",
        "denoland/deno:debian",
        "Deno 2.x",
        &["DENO_DIR=/home/user/.cache/deno"],
    ),
    ("go", "golang:1.24", "Go 1.24", &[]),
    (
        "rust",
        "rust:1-slim",
        "Rust stable (cargo available)",
        &[
            "CARGO_HOME=/home/user/.cargo",
            "PATH=/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        ],
    ),
    (
        "ruby",
        "ruby:3.3-slim",
        "Ruby 3.3 (gem and bundler available)",
        &[
            "GEM_HOME=/home/user/.gem",
            "BUNDLE_APP_CONFIG=/home/user/.bundle",
            "PATH=/home/user/.gem/bin:/usr/local/bundle/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        ],
    ),
    (
        "java",
        "eclipse-temurin:21-jdk",
        "Java 21 JDK (Eclipse Temurin)",
        &[],
    ),
    ("php", "php:8.3-cli", "PHP 8.3 CLI", &[]),
];

fn allowed(actor: &Actor) -> AppResult<()> {
    match actor.is_admin() {
        true => Ok(()),
        false => Err(AppError::Forbidden(
            "Only owners and admins can use sandboxes.",
        )),
    }
}

pub async fn read(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    allowed(actor)?;
    Ok(match action {
        "templates" => TEMPLATES
            .iter()
            .map(|(name, image, description, env)| {
                let mut template = json!({"name": name, "image": image, "user": "1000:1000",
                    "workdir": "/home/user", "description": description});
                if !env.is_empty() {
                    template["env"] = json!(env);
                }
                template
            })
            .collect(),
        "list" => list(app, actor, i).await?,
        "one" => {
            let mut row = find(app, actor, &i.text("sandboxId")).await?;
            let server: Option<Value> = sqlx::query_scalar(
                r#"select jsonb_build_object('serverId', "serverId", 'name', name, 'serverStatus', "serverStatus")
                   from server where "serverId" = $1"#,
            )
            .bind(row["serverId"].as_str())
            .fetch_optional(&app.pool)
            .await?;
            row["server"] = server.unwrap_or(Value::Null);
            row
        }
        "readFile" => {
            let (row, target) = running(app, actor, i).await?;
            let path = absolute(&i.text("path"))?;
            let content = read_file(app, &row, &target, &path).await?;
            let encoding = encoding(i)?;
            let text = match encoding {
                "base64" => STANDARD.encode(&content),
                _ => String::from_utf8_lossy(&content).into_owned(),
            };
            json!({"path": path, "size": content.len(), "encoding": encoding, "content": text})
        }
        "listFiles" => {
            let (row, target) = running(app, actor, i).await?;
            let path = match i.text("path") {
                p if p.is_empty() => text(&row, "workdir").to_string(),
                p => absolute(&p)?,
            };
            list_files(app, &row, &target, &path).await?
        }
        _ => return Err(AppError::NotFound),
    })
}

pub async fn write(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    allowed(actor)?;
    match action {
        "create" => create(app, actor, i).await,
        "exec" => {
            let request = ExecRequest::of(i)?;
            let row = find(app, actor, &i.text("sandboxId")).await?;
            let out = run(app, actor, &row, request, None).await?;
            Ok(
                json!({"stdout": out.stdout, "stderr": out.stderr, "exitCode": out.exit_code,
                "timedOut": out.timed_out, "truncated": out.truncated}),
            )
        }
        "writeFile" => {
            let (row, target) = running(app, actor, i).await?;
            let path = absolute(&i.text("path"))?;
            let content = match encoding(i)? {
                "base64" => STANDARD
                    .decode(i.text("content"))
                    .map_err(|_| AppError::BadRequest("The content is not valid base64.".into()))?,
                _ => i.text("content").into_bytes(),
            };
            let mode = i.text("mode").parse().unwrap_or(0o644);
            write_file(app, &row, &target, &path, &content, mode).await?;
            Ok(json!({"path": path, "size": content.len()}))
        }
        "setTimeout" => {
            let ms = number(i, "timeoutMs", 0, 10_000, DAY_MS)?;
            let (row, target) = running(app, actor, i).await?;
            let script = format!(
                "echo {} > {STATE}/timeout && echo 1 > {STATE}/activity",
                (ms + 999) / 1000
            );
            let out = exec(&target, &row, &Exec::internal(&script, "0:0"), None).await?;
            gone(app, &row, &out).await?;
            if out.exit_code != 0 {
                return bad(format!(
                    "Unable to update the timeout: {}",
                    out.stderr.trim()
                ));
            }
            sqlx::query(
                r#"update sandbox set "timeoutMs" = $2, "lastActivityAt" = now(),
                     "expiresAt" = least(now() + $2 * interval '1 millisecond', "deadlineAt")
                   where "sandboxId" = $1"#,
            )
            .bind(text(&row, "sandboxId"))
            .bind(ms as i32)
            .execute(&app.pool)
            .await?;
            find(app, actor, text(&row, "sandboxId")).await
        }
        "kill" | "remove" => {
            let row = find(app, actor, &i.text("sandboxId")).await?;
            let id = text(&row, "sandboxId");
            let (_, target) = servers::open(app, actor, server(&row)).await?;
            remove_container(&target, id).await?;
            if action == "remove" {
                sqlx::query(r#"delete from sandbox where "sandboxId" = $1"#)
                    .bind(id)
                    .execute(&app.pool)
                    .await?;
                return Ok(true.into());
            }
            mark_killed(app, id).await?;
            find(app, actor, id).await
        }
        _ => Err(AppError::NotFound),
    }
}

fn text<'a>(row: &'a Value, field: &str) -> &'a str {
    row[field].as_str().unwrap_or("")
}

fn server(row: &Value) -> &str {
    row["serverId"].as_str().unwrap_or("local")
}

fn encoding(i: &Input) -> AppResult<&'static str> {
    match i.text("encoding").as_str() {
        "" | "utf8" => Ok("utf8"),
        "base64" => Ok("base64"),
        _ => bad("The encoding must be utf8 or base64."),
    }
}

fn number(i: &Input, field: &str, default: i64, min: i64, max: i64) -> AppResult<i64> {
    let value = i.text(field);
    if value.is_empty() && default != 0 {
        return Ok(default);
    }
    match value.parse::<i64>() {
        Ok(n) if (min..=max).contains(&n) => Ok(n),
        _ => bad(format!("{field} must be from {min} to {max}.")),
    }
}

fn absolute(path: &str) -> AppResult<String> {
    if !path.starts_with('/') || path.len() > 4096 || path.contains('\0') {
        return bad("Enter a path that starts with a slash.");
    }
    Ok(path.into())
}

async fn expire(app: &App) -> AppResult<()> {
    sqlx::query(
        r#"update sandbox set status = 'error' where status = 'creating'
             and "createdAt"::timestamptz < now() - interval '10 minutes'"#,
    )
    .execute(&app.pool)
    .await?;
    let ended = sqlx::query(
        r#"update sandbox set status = 'killed', "killedAt" = least("expiresAt", "deadlineAt")
           where status = 'running' and least("expiresAt", "deadlineAt") <= now()
           returning "sandboxId", "serverId", "organizationId""#,
    )
    .fetch_all(&app.pool)
    .await?;
    for row in ended {
        let (id, server, org): (String, Option<String>, String) =
            (row.get(0), row.get(1), row.get(2));
        let app = app.clone();
        tokio::spawn(async move {
            let actor = runs::timetable(org);
            let server = server.as_deref().unwrap_or("local");
            let removed = match servers::reach(&app, &actor, server).await {
                Ok((_, target)) => remove_container(&target, &id).await,
                Err(e) => Err(e),
            };
            if let Err(e) = removed {
                tracing::warn!("container of the expired sandbox {id}: {e:?}");
            }
        });
    }
    Ok(())
}

/// Ends sandboxes whose time is over, also those that keep themselves busy.
pub async fn reap(app: App) {
    let mut every = tokio::time::interval(Duration::from_secs(30));
    loop {
        every.tick().await;
        if let Err(e) = expire(&app).await {
            tracing::warn!("expiry of sandboxes: {e:?}");
        }
    }
}

async fn find(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    expire(app).await?;
    sqlx::query_scalar(
        r#"select to_jsonb(s) - 'envVars' from sandbox s where "sandboxId" = $1 and "organizationId" = $2"#,
    )
    .bind(id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)
}

async fn running(app: &App, actor: &Actor, i: &Input) -> AppResult<(Value, Target)> {
    let row = find(app, actor, &i.text("sandboxId")).await?;
    check_running(&row)?;
    let (_, target) = servers::open(app, actor, server(&row)).await?;
    Ok((row, target))
}

fn check_running(row: &Value) -> AppResult<()> {
    if row["status"] != "running" {
        return bad(format!("Sandbox is {}", text(row, "status")));
    }
    Ok(())
}

async fn mark_killed(app: &App, id: &str) -> AppResult<()> {
    sqlx::query(
        r#"update sandbox set status = 'killed', "killedAt" = now()
           where "sandboxId" = $1 and status <> 'killed'"#,
    )
    .bind(id)
    .execute(&app.pool)
    .await?;
    Ok(())
}

fn container(id: &str) -> String {
    format!("dokploy-sandbox-{id}")
}

async fn remove_container(target: &Target, id: &str) -> AppResult<()> {
    let path = format!("/containers/{}?force=true", container(id));
    let (status, reply) = swarm::api(target, "DELETE", &path, None, None).await?;
    // 409 means that Docker is removing it already.
    if status >= 300 && status != 404 && status != 409 {
        return bad(format!(
            "Could not remove the sandbox container: {}",
            text(&reply, "message")
        ));
    }
    Ok(())
}

async fn list(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    expire(app).await?;
    let filtered = i.has("serverId");
    let wanted = Some(i.text("serverId")).filter(|s| !s.is_empty() && s != "local");
    let mut rows: Vec<Value> = sqlx::query_scalar(
        r#"select to_jsonb(s) - 'envVars' from sandbox s where "organizationId" = $1
             and (not $2 or "serverId" is not distinct from $3) order by "createdAt" desc"#,
    )
    .bind(&actor.org_id)
    .bind(filtered)
    .bind(&wanted)
    .fetch_all(&app.pool)
    .await?;
    if !filtered || rows.iter().all(|r| r["status"] != "running") {
        return Ok(rows.into());
    }
    let filters = json!({"label": [format!("{LABEL}=true"), format!("dokploy.organizationId={}", actor.org_id)]});
    let encoded: String = filters
        .to_string()
        .bytes()
        .map(|b| format!("%{b:02X}"))
        .collect();
    let live = match servers::reach(app, actor, wanted.as_deref().unwrap_or("local")).await {
        Ok((_, target)) => {
            let path = format!("/containers/json?filters={encoded}");
            swarm::api(&target, "GET", &path, None, None).await.ok()
        }
        Err(_) => None,
    };
    let Some((200, Value::Array(live))) = live else {
        return Ok(rows.into());
    };
    for row in rows.iter_mut().filter(|r| r["status"] == "running") {
        let id = text(row, "containerId").to_string();
        if !live.iter().any(|c| c["Id"] == id.as_str()) {
            mark_killed(app, text(row, "sandboxId")).await?;
            row["status"] = "killed".into();
        }
    }
    Ok(rows.into())
}

fn lifetime_script(seconds_left: i64, timeout_ms: i64) -> String {
    let idle = (timeout_ms + 999) / 1000;
    format!(
        "mkdir -p {STATE} 2>/dev/null
echo {idle} 2>/dev/null > {STATE}/timeout
echo 0 2>/dev/null > {STATE}/activity
chmod 666 {STATE}/activity 2>/dev/null
(
idle=0
while sleep 5; do
x=; read -r x 2>/dev/null < {STATE}/activity
if [ \"$x\" = 1 ]; then echo 0 2>/dev/null > {STATE}/activity; idle=0; else idle=$((idle + 5)); fi
i=; read -r i 2>/dev/null < {STATE}/timeout
case \"$i\" in ''|*[!0-9]*) continue;; esac
if [ \"$idle\" -ge \"$i\" ]; then kill $$; exit 0; fi
done
) &
exec sleep {seconds_left}"
    )
}

fn variables(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#') && l.contains('=') && !l.contains('\0'))
        .map(str::to_string)
        .collect()
}

fn default_name(template: Option<&str>, image: &str, at: chrono::DateTime<chrono::Utc>) -> String {
    let label = template.unwrap_or_else(|| {
        let base = image.split('@').next().unwrap_or(image);
        let base = base.rsplit('/').next().unwrap_or(base);
        let base = base.split(':').next().unwrap_or(base);
        if base.is_empty() { "sandbox" } else { base }
    });
    let suffix = format!(" ({})", at.format("%Y-%m-%d %H:%M UTC"));
    let max_label = 64_usize.saturating_sub(suffix.chars().count());
    let label: String = label.chars().take(max_label).collect();
    format!("{label}{suffix}")
}

async fn create(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let template = match i.text("template") {
        t if t.is_empty() => None,
        t => Some(
            TEMPLATES
                .iter()
                .find(|(name, ..)| *name == t)
                .ok_or_else(|| AppError::BadRequest("Unknown template.".into()))?,
        ),
    };
    let image = match i.text("image") {
        image if image.is_empty() => template.map(|t| t.1.to_string()).unwrap_or_default(),
        image => image,
    };
    if image.len() > 255 || !is_image_ref(&image) {
        return bad("Choose a template or enter a valid image.");
    }
    let server_id = Some(i.text("serverId")).filter(|s| !s.is_empty() && s != "local");
    servers::check(app, actor, server_id.as_deref().unwrap_or("local")).await?;
    let cpu = match i.text("cpu") {
        c if c.is_empty() => 1.0,
        c => c
            .parse::<f64>()
            .ok()
            .filter(|c| (0.1..=64.0).contains(c))
            .ok_or_else(|| AppError::BadRequest("cpu must be from 0.1 to 64.".into()))?,
    };
    let memory = number(i, "memoryMb", 512, 64, 262_144)?;
    let pids = number(i, "pidsLimit", 256, 16, 65_536)?;
    let timeout = number(i, "timeoutMs", 300_000, 10_000, DAY_MS)?;
    let lifetime = number(i, "maxLifetimeMs", DAY_MS, 60_000, DAY_MS)?;
    let network = match i.text("networkMode").as_str() {
        "" | "isolated" => "isolated",
        "internet" => "internet",
        _ => return bad("The network mode must be isolated or internet."),
    };
    let workdir = match i.text("workdir") {
        w if w.is_empty() => "/home/user".to_string(),
        w => absolute(&w)?,
    };
    let runtime = i.text("runtime");
    if runtime.len() > 64 || !(runtime.is_empty() || crate::util::is_docker_name(&runtime)) {
        return bad("Invalid runtime name.");
    }
    let typed = i.text("envVars");
    if typed.len() > 65_536 {
        return bad("The variables are too long.");
    }
    let mut env = template.map_or_else(Vec::new, |t| variables(&t.3.join("\n")));
    env.extend(variables(&typed));
    let now = chrono::Utc::now();
    let created_at = now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let typed_name = i.text("name");
    let trimmed = typed_name.trim();
    let name = if trimmed.is_empty() {
        default_name(template.map(|t| t.0), &image, now)
    } else if trimmed.chars().count() <= 64 {
        trimmed.to_string()
    } else {
        return bad("Enter a name of up to 64 characters.");
    };
    let id = random(21);
    sqlx::query(
        r#"insert into sandbox ("sandboxId", name, "organizationId", "serverId", image, template, cpu, "memoryMb",
             "pidsLimit", "timeoutMs", "deadlineAt", "networkMode", "envVars", workdir, "user", runtime, status, "createdAt")
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + $11 * interval '1 millisecond',
             $12::"sandboxNetworkMode", $13, $14, '1000:1000', $15, 'creating', $16)"#,
    )
    .bind(&id)
    .bind(&name)
    .bind(&actor.org_id)
    .bind(&server_id)
    .bind(&image)
    .bind(template.map(|t| t.0))
    .bind(cpu as f32)
    .bind(memory as i32)
    .bind(pids as i32)
    .bind(timeout as i32)
    .bind(lifetime)
    .bind(network)
    .bind((!env.is_empty()).then(|| crypto::encrypt(&env.join("\n"))))
    .bind(&workdir)
    .bind((!runtime.is_empty()).then_some(&runtime))
    .bind(created_at)
    .execute(&app.pool)
    .await?;

    let mut vars = vec![format!("HOME={workdir}")];
    vars.extend(env);
    let mut spec = json!({
        "Image": image,
        "Entrypoint": [""],
        "Cmd": ["sh", "-c", lifetime_script(lifetime / 1000, timeout)],
        "WorkingDir": workdir,
        "Env": vars,
        "User": "0:0",
        "Labels": {LABEL: "true", "dokploy.sandboxId": id, "dokploy.organizationId": actor.org_id},
        "HostConfig": {
            "Init": true,
            "NanoCpus": (cpu * 1e9).round() as i64,
            "Memory": memory << 20,
            "MemorySwap": memory << 20,
            "PidsLimit": pids,
            "CapDrop": ["ALL"],
            "SecurityOpt": ["no-new-privileges"],
            "RestartPolicy": {"Name": "no"},
            "AutoRemove": true,
            "LogConfig": {"Type": "json-file", "Config": {"max-size": "10m", "max-file": "1"}},
            "NetworkMode": network_name(network),
        },
    });
    if !runtime.is_empty() {
        spec["HostConfig"]["Runtime"] = runtime.into();
    }
    let started = async {
        let (_, target) =
            servers::open(app, actor, server_id.as_deref().unwrap_or("local")).await?;
        let started = start(&target, &id, &image, network, &workdir, &spec).await;
        if started.is_err() {
            let _ = remove_container(&target, &id).await;
        }
        started
    }
    .await;
    match started {
        Ok(container_id) => {
            sqlx::query(
                r#"update sandbox set "containerId" = $2, status = 'running', "lastActivityAt" = now(),
                     "expiresAt" = least(now() + "timeoutMs" * interval '1 millisecond', "deadlineAt")
                   where "sandboxId" = $1"#,
            )
            .bind(&id)
            .bind(container_id)
            .execute(&app.pool)
            .await?;
            find(app, actor, &id).await
        }
        Err(e) => {
            sqlx::query(r#"update sandbox set status = 'error' where "sandboxId" = $1"#)
                .bind(&id)
                .execute(&app.pool)
                .await?;
            bad(format!(
                "Error creating sandbox: {}",
                crate::jobs::describe(e)
            ))
        }
    }
}

fn network_name(mode: &str) -> &'static str {
    match mode {
        "internet" => "dokploy-sandboxes",
        _ => "dokploy-sandboxes-isolated",
    }
}

/// Containers on these networks cannot talk to each other.
async fn ensure_network(target: &Target, mode: &str) -> AppResult<()> {
    const ICC: &str = "com.docker.network.bridge.enable_icc";
    let name = network_name(mode);
    let path = format!("/networks/{name}");
    let (status, found) = swarm::api(target, "GET", &path, None, None).await?;
    if status == 200 {
        if found["Options"][ICC] == "false" {
            return Ok(());
        }
        let (status, _) = swarm::api(target, "DELETE", &path, None, None).await?;
        if status >= 300 {
            return bad(format!(
                "Network {name} allows traffic between containers and is in use. Remove the containers attached to it and try again."
            ));
        }
    }
    let network = json!({"Name": name, "Driver": "bridge", "Internal": mode == "isolated",
        "CheckDuplicate": true, "Options": {ICC: "false"}, "Labels": {LABEL: "true"}});
    let (status, reply) =
        swarm::api(target, "POST", "/networks/create", None, Some(&network)).await?;
    if status >= 300 && status != 409 {
        return bad(format!(
            "Could not create the network: {}",
            text(&reply, "message")
        ));
    }
    Ok(())
}

async fn start(
    target: &Target,
    id: &str,
    image: &str,
    network: &str,
    workdir: &str,
    spec: &Value,
) -> AppResult<String> {
    let (status, _) =
        swarm::api(target, "GET", &format!("/images/{image}/json"), None, None).await?;
    if status != 200 {
        let pull = as_root(&format!("docker pull -q {}", quote(image)));
        target
            .run(&pull, Stdin::None, None, Duration::from_secs(600))
            .await?
            .ok()?;
    }
    ensure_network(target, network).await?;
    let path = format!("/containers/create?name={}", container(id));
    let (status, created) = swarm::api(target, "POST", &path, None, Some(spec)).await?;
    if status >= 300 {
        return bad(text(&created, "message").to_string());
    }
    let container_id = text(&created, "Id").to_string();
    let path = format!("/containers/{}/start", container(id));
    let (status, reply) = swarm::api(target, "POST", &path, None, None).await?;
    if status >= 300 {
        return bad(text(&reply, "message").to_string());
    }
    let exited = "The container exited right after starting. Sandbox images must include sh, sleep and date.";
    let path = format!("/containers/{}/json", container(id));
    let running = async || -> AppResult<bool> {
        let (status, state) = swarm::api(target, "GET", &path, None, None).await?;
        Ok(status == 200 && state["State"]["Running"] == true)
    };
    let trimmed = workdir.trim_end_matches('/');
    if let Some((parent, name)) = trimmed.rsplit_once('/') {
        let parent = if parent.is_empty() { "/" } else { parent };
        let row = json!({"sandboxId": id});
        let mkdir = format!("mkdir -p {}", quote(parent));
        let made = exec(target, &row, &Exec::internal(&mkdir, "0:0"), None).await?;
        // With an init process Docker reports a start even when the image has no shell.
        if made.exit_code != 0 {
            return bad(match running().await? {
                true => made.stderr.trim(),
                false => exited,
            });
        }
        let archive = archive(name, None, 0o755)?;
        copy_in(target, id, parent, &archive).await?;
    }
    if !running().await? {
        return bad(exited);
    }
    Ok(container_id)
}

/// A tar with one entry that belongs to the sandbox user: a folder, or a file with this content.
fn archive(name: &str, content: Option<&[u8]>, mode: u32) -> AppResult<Vec<u8>> {
    let mut header = tar::Header::new_gnu();
    header.set_uid(1000);
    header.set_gid(1000);
    header.set_mode(mode & 0o7777);
    header.set_mtime(chrono::Utc::now().timestamp().max(0) as u64);
    header.set_entry_type(match content {
        Some(_) => tar::EntryType::Regular,
        None => tar::EntryType::Directory,
    });
    header.set_size(content.map_or(0, |c| c.len() as u64));
    let mut builder = tar::Builder::new(Vec::new());
    builder
        .append_data(&mut header, name, content.unwrap_or_default())
        .map_err(anyhow::Error::from)?;
    Ok(builder.into_inner().map_err(anyhow::Error::from)?)
}

async fn copy_in(target: &Target, id: &str, folder: &str, tar: &[u8]) -> AppResult<()> {
    let command = as_root(&format!(
        "docker cp - {}",
        quote(&format!("{}:{folder}", container(id)))
    ));
    let out = target
        .run(&command, Stdin::Data(tar), None, Duration::from_secs(60))
        .await?;
    if out.code != 0 {
        return bad(format!(
            "Could not write into the sandbox: {}",
            out.stderr.trim()
        ));
    }
    Ok(())
}

struct Exec<'a> {
    command: &'a str,
    user: &'a str,
    cwd: Option<&'a str>,
    env: &'a [(String, String)],
    limit: Duration,
    max: usize,
}

impl<'a> Exec<'a> {
    fn internal(command: &'a str, user: &'a str) -> Self {
        Self {
            command,
            user,
            cwd: None,
            env: &[],
            limit: INTERNAL,
            max: MAX_OUTPUT,
        }
    }
}

pub struct Done {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: u32,
    pub timed_out: bool,
    pub truncated: bool,
    container_killed: bool,
}

/// How much of the bytes can be turned into text without cutting a character in two.
fn whole(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => bytes.len(),
    }
}

/// Runs a command in the container. `live` receives the output as it comes, marked true for errors.
async fn exec(
    target: &Target,
    row: &Value,
    e: &Exec<'_>,
    live: Option<&mpsc::Sender<(bool, String)>>,
) -> AppResult<Done> {
    let name = container(text(row, "sandboxId"));
    let marker = random(21);
    let mut command = format!("exec docker exec -u {}", quote(e.user));
    if let Some(cwd) = e.cwd {
        command += &format!(" -w {}", quote(cwd));
    }
    for (key, value) in e.env {
        command += &format!(" -e {}", quote(&format!("{key}={value}")));
    }
    command += &format!(" -e {EXEC_MARK}={marker} {name} sh -c {}", quote(e.command));
    let mut session = target.start(&as_root(&command), None).await?;

    let mut kept = [Vec::new(), Vec::new()];
    let mut pending = [Vec::new(), Vec::new()];
    let (mut truncated, mut timed_out, mut container_killed) = (false, false, false);
    let mut exit_code = 1;
    let mut deadline = tokio::time::Instant::now() + e.limit;
    loop {
        let Ok(event) = tokio::time::timeout_at(deadline, session.output.recv()).await else {
            if !timed_out {
                timed_out = true;
                // Ending the client leaves the processes running, so they are found by their mark.
                let kill = format!(
                    "for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' < \"$f\" 2>/dev/null | grep -qx {EXEC_MARK}={marker} && {{ p=${{f#/proc/}}; kill -9 \"${{p%/environ}}\" 2>/dev/null; }}; done; true"
                );
                let kill = as_root(&format!(
                    "docker exec -u {} {name} sh -c {}",
                    quote(e.user),
                    quote(&kill)
                ));
                let _ = target.run(&kill, Stdin::None, None, INTERNAL).await;
                deadline = tokio::time::Instant::now() + Duration::from_secs(3);
                continue;
            }
            let path = format!("/containers/{name}/kill");
            let (status, _) = swarm::api(target, "POST", &path, None, None).await?;
            container_killed = status < 300;
            break;
        };
        let (error, data) = match event {
            Some(Event::Data(data)) => (false, data),
            Some(Event::Error(data)) => (true, data),
            Some(Event::Exit(code)) => {
                exit_code = code;
                break;
            }
            None => break,
        };
        let at = usize::from(error);
        let room = e.max.saturating_sub(kept[at].len());
        truncated |= data.len() > room;
        kept[at].extend_from_slice(&data[..data.len().min(room)]);
        if let Some(live) = live {
            pending[at].extend_from_slice(&data);
            let cut = whole(&pending[at]);
            let piece: Vec<u8> = pending[at].drain(..cut).collect();
            if !piece.is_empty() {
                let _ = live
                    .send((error, String::from_utf8_lossy(&piece).into_owned()))
                    .await;
            }
        }
    }
    let [stdout, stderr] = kept.map(|k| String::from_utf8_lossy(&k).into_owned());
    Ok(Done {
        stdout,
        stderr,
        exit_code: if timed_out { 124 } else { exit_code },
        timed_out,
        truncated,
        container_killed,
    })
}

/// Notices that the container has ended in the meantime.
async fn gone(app: &App, row: &Value, out: &Done) -> AppResult<()> {
    let error = &out.stderr;
    if out.exit_code != 0
        && error.starts_with("Error")
        && (error.contains("No such container") || error.contains("is not running"))
    {
        mark_killed(app, text(row, "sandboxId")).await?;
        return bad("Sandbox is killed");
    }
    Ok(())
}

async fn touch(app: &App, row: &Value) -> AppResult<()> {
    sqlx::query(
        r#"update sandbox set "lastActivityAt" = now(),
             "expiresAt" = least(now() + "timeoutMs" * interval '1 millisecond', "deadlineAt")
           where "sandboxId" = $1"#,
    )
    .bind(text(row, "sandboxId"))
    .execute(&app.pool)
    .await?;
    Ok(())
}

pub struct ExecRequest {
    command: String,
    cwd: Option<String>,
    env: Vec<(String, String)>,
    limit: Duration,
}

impl ExecRequest {
    pub fn of(i: &Input) -> AppResult<Self> {
        let command = i.text("cmd");
        if command.is_empty() || command.len() > 65_536 || command.contains('\0') {
            return bad("Enter a command.");
        }
        let cwd = match i.text("cwd") {
            c if c.is_empty() => None,
            c => Some(absolute(&c)?),
        };
        let mut env = Vec::new();
        let given: Value = serde_json::from_str(&i.text("env")).unwrap_or_default();
        for (key, value) in given.as_object().into_iter().flatten() {
            let value = value.as_str().filter(|v| !v.contains('\0'));
            match value {
                Some(value) if crate::util::is_identifier(key) => {
                    env.push((key.clone(), value.to_string()));
                }
                _ => return bad(format!("{key} is not a usable variable.")),
            }
        }
        let ms = number(i, "timeoutMs", 60_000, 1000, 600_000)?;
        Ok(Self {
            command,
            cwd,
            env,
            limit: Duration::from_millis(ms as u64),
        })
    }
}

pub async fn run(
    app: &App,
    actor: &Actor,
    row: &Value,
    request: ExecRequest,
    live: Option<&mpsc::Sender<(bool, String)>>,
) -> AppResult<Done> {
    allowed(actor)?;
    check_running(row)?;
    let (_, target) = servers::open(app, actor, server(row)).await?;
    touch(app, row).await?;
    let command = format!("echo 1 2>/dev/null > {STATE}/activity; {}", request.command);
    let e = Exec {
        command: &command,
        user: "1000:1000",
        cwd: request.cwd.as_deref().or_else(|| row["workdir"].as_str()),
        env: &request.env,
        limit: request.limit,
        max: MAX_OUTPUT,
    };
    let out = exec(&target, row, &e, live).await?;
    if out.container_killed {
        mark_killed(app, text(row, "sandboxId")).await?;
    }
    gone(app, row, &out).await?;
    Ok(out)
}

/// The sandbox for the console, checked again for every command.
pub async fn for_console(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    allowed(actor)?;
    find(app, actor, id).await
}

async fn write_file(
    app: &App,
    row: &Value,
    target: &Target,
    path: &str,
    content: &[u8],
    mode: u32,
) -> AppResult<()> {
    if content.len() > MAX_FILE {
        return bad("A file can have up to 10 MB.");
    }
    let Some((folder, name)) = path.rsplit_once('/') else {
        return bad("Path must point to a file");
    };
    if matches!(name, "" | "." | "..") {
        return bad("Path must point to a file");
    }
    let folder = if folder.is_empty() { "/" } else { folder };
    touch(app, row).await?;
    let mkdir = format!(
        "echo 1 2>/dev/null > {STATE}/activity; mkdir -p {}",
        quote(folder)
    );
    let out = exec(target, row, &Exec::internal(&mkdir, "1000:1000"), None).await?;
    gone(app, row, &out).await?;
    if out.exit_code != 0 {
        return bad(format!(
            "Unable to create the folder: {}",
            out.stderr.trim()
        ));
    }
    copy_in(
        target,
        text(row, "sandboxId"),
        folder,
        &archive(name, Some(content), mode)?,
    )
    .await
}

async fn read_file(app: &App, row: &Value, target: &Target, path: &str) -> AppResult<Vec<u8>> {
    let source = format!("{}:{path}", container(text(row, "sandboxId")));
    // Cut off a little above the limit, so that a huge folder is not sent either.
    let command = as_root(&format!(
        "docker cp {} - | head -c {} | base64",
        quote(&source),
        MAX_FILE + 65_536
    ));
    let out = target
        .run(&command, Stdin::None, None, Duration::from_secs(60))
        .await?;
    let encoded: String = out.stdout.split_whitespace().collect();
    let bytes = STANDARD.decode(encoded).map_err(anyhow::Error::from)?;
    if bytes.is_empty() {
        if out.stderr.contains("No such container:") {
            mark_killed(app, text(row, "sandboxId")).await?;
            return bad("Sandbox is killed");
        }
        return bad("File not found");
    }
    first_file(&bytes)
}

fn first_file(tar: &[u8]) -> AppResult<Vec<u8>> {
    let mut archive = tar::Archive::new(tar);
    let mut entries = archive.entries().map_err(anyhow::Error::from)?;
    let Some(entry) = entries.next() else {
        return bad("File not found");
    };
    let mut entry = entry.map_err(anyhow::Error::from)?;
    if !entry.header().entry_type().is_file() {
        return bad("This is not a regular file.");
    }
    if entry.size() > MAX_FILE as u64 {
        return bad("A file can have up to 10 MB.");
    }
    let mut content = Vec::new();
    std::io::Read::read_to_end(&mut entry, &mut content).map_err(anyhow::Error::from)?;
    Ok(content)
}

async fn list_files(app: &App, row: &Value, target: &Target, path: &str) -> AppResult<Value> {
    touch(app, row).await?;
    // busybox has no `find -printf`, but its `stat -c` reads the same formats as the GNU one.
    let find = format!(
        "echo 1 2>/dev/null > {STATE}/activity; find {} -mindepth 1 -maxdepth 1 -exec stat -c '%F\t%s\t%Y\t%a\t%n' {{}} +",
        quote(path)
    );
    let mut e = Exec::internal(&find, "1000:1000");
    e.max = 4 << 20;
    let out = exec(target, row, &e, None).await?;
    gone(app, row, &out).await?;
    if out.exit_code != 0 {
        return bad(format!("Unable to list files: {}", out.stderr.trim()));
    }
    let entries = sorted(out.stdout.lines().filter_map(found).collect());
    Ok(json!({"path": path, "entries": entries}))
}

fn found(line: &str) -> Option<Value> {
    let mut parts = line.splitn(5, '\t');
    let (kind, size, time, mode, path) = (
        parts.next()?,
        parts.next()?,
        parts.next()?,
        parts.next()?,
        parts.next()?,
    );
    let kind = match kind {
        "regular file" | "regular empty file" => "file",
        "directory" => "directory",
        "symbolic link" => "symlink",
        _ => "other",
    };
    let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    let modified = time
        .parse::<i64>()
        .ok()
        .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    Some(
        json!({"name": name, "type": kind, "size": size.parse::<u64>().ok(),
        "mode": mode, "modifiedAt": modified}),
    )
}

fn sorted(mut entries: Vec<Value>) -> Vec<Value> {
    entries.sort_by_key(|e| {
        (
            e["type"] != "directory",
            e["name"].as_str().unwrap_or("").to_lowercase(),
        )
    });
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archives_give_back_their_file() {
        let tar = archive("a.txt", Some(b"hello"), 0o600).unwrap();
        assert_eq!(first_file(&tar).unwrap(), b"hello");
        assert!(first_file(&archive("dir", None, 0o755).unwrap()).is_err());
    }

    #[test]
    fn output_is_never_cut_inside_a_character() {
        let bytes = "a€".as_bytes();
        assert_eq!(whole(&bytes[..2]), 1);
        assert_eq!(whole(bytes), bytes.len());
    }

    #[test]
    fn input_is_checked() {
        assert!(absolute("relative").is_err() && absolute("/a").is_ok());
        assert_eq!(variables("A=1\n# B=2\n\nC"), vec!["A=1"]);
        assert!(lifetime_script(60, 10_500).contains("echo 11 "));
        let listed = sorted(
            [
                "regular empty file\t0\t60\t644\t/a/b",
                "directory\t4096\t60\t755\t/a/z",
            ]
            .into_iter()
            .filter_map(found)
            .collect(),
        );
        assert_eq!(
            (&listed[0]["name"], &listed[1]["type"]),
            (&json!("z"), &json!("file"))
        );
    }

    #[test]
    fn default_names_show_template_and_time() {
        let at: chrono::DateTime<chrono::Utc> = "2026-12-31T14:32:00Z".parse().unwrap();
        assert_eq!(
            default_name(Some("node"), "node:22-slim", at),
            "node (2026-12-31 14:32 UTC)"
        );
        assert_eq!(
            default_name(None, "ghcr.io/org/custom-runner:v2@sha256:abc", at),
            "custom-runner (2026-12-31 14:32 UTC)"
        );
        let long_name = default_name(None, &format!("{}:latest", "a".repeat(60)), at);
        assert!(long_name.chars().count() <= 64);
        assert!(long_name.ends_with(" (2026-12-31 14:32 UTC)"));
    }
}
