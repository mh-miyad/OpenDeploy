//! The one command that a person pastes on a new VPS to connect it.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use russh::keys::ssh_key::{Algorithm, LineEnding, PrivateKey};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;

use crate::access::{self, Actor};
use crate::api::{self, Input};
use crate::auth::{Session, User};
use crate::error::{AppError, AppResult, bad};
use crate::exec::Input as Stdin;
use crate::util::{app_name, now_iso, random};
use crate::{App, crypto, servers};

const LIFETIME: i64 = 60 * 60;
const INVALID: &str = "This command is not valid. Generate a new one in OpenDeploy.";

/// The operations of the interface that this module answers. `None` for every other name.
pub async fn call(
    app: &App,
    actor: &Actor,
    name: &str,
    input: &Map<String, Value>,
    writes: bool,
) -> AppResult<Option<Value>> {
    let i = Input::new(input.clone());
    let server = i.text("serverId");
    Ok(Some(match (name, writes) {
        ("server.generateConnectCommand", true) => generate(app, actor, &i, input).await?,
        ("server.connectStatus", false) => status(app, actor, &i).await?,
        // Only the hosted onboarding of Dokploy records a failure here.
        ("server.connectFailure", false) => {
            api::allow(actor, "server.create", "", &i)?;
            Value::Null
        }
        ("server.checkConnection", false) => {
            api::allow(actor, "server.one", &server, &i)?;
            let (_, target) = servers::reach(app, actor, &server).await?;
            servers::looking(target.root("true")).await?.ok()?;
            true.into()
        }
        ("server.getDefaultCommand", false) => {
            api::allow(actor, "server.one", &server, &i)?;
            servers::reach(app, actor, &server).await?;
            crate::setup::prepare_script().into()
        }
        ("server.setupLog", false) => setup_log(app, actor, &server, &i).await?,
        ("server.validate", false) => {
            api::allow(actor, "server.validate", &server, &i)?;
            let (_, target) = servers::reach(app, actor, &server).await?;
            let run = target.run(VALIDATE, Stdin::None, None, Duration::from_secs(60));
            validation(&servers::looking(run).await?.ok()?)
        }
        _ => return Ok(None),
    }))
}

const VALIDATE: &str = r#"
sudo=""
mode=none
if [ "$(id -u)" = 0 ]; then mode=root; elif sudo -n true 2>/dev/null; then mode=sudo; sudo="sudo -n"; fi
echo "privilege=$mode"
for tool in docker rclone nixpacks pack railpack; do
  command -v "$tool" >/dev/null || continue
  case "$tool" in
    nixpacks|pack|railpack) v=$("$tool" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*' | head -n 1) ;;
    docker) v=$(docker --version | awk '{print $3}' | sed 's/,//') ;;
    *) v=$(rclone --version | head -n 1 | awk '{print $2}' | sed 's/^v//') ;;
  esac
  echo "$tool=$v"
done
image=$($sudo docker service inspect dokploy-traefik --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)
[ -n "$image" ] || image=$($sudo docker container inspect dokploy-traefik --format '{{.Config.Image}}' 2>/dev/null)
[ -z "$image" ] || echo "traefik=$(echo "$image" | sed 's/@.*//' | awk -F: '{print $NF}' | sed 's/^v//')"
$sudo docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null | grep -qx active && echo swarm=yes
$sudo docker network inspect dokploy-network >/dev/null 2>&1 && echo network=yes
[ -d /etc/dokploy ] && echo directory=yes
if [ "$mode" = root ] || id -nG | grep -qw docker; then echo group=yes; fi
true
"#;

/// The answer in the shape of Dokploy, which the interface reads.
fn validation(found: &str) -> Value {
    let get = |name: &str| {
        found
            .lines()
            .filter_map(|l| l.split_once('='))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.trim())
    };
    let tool = |name: &str| {
        let version = get(name);
        json!({"enabled": version.is_some(), "version": version.unwrap_or("0.0.0")})
    };
    json!({
        "docker": tool("docker"), "rclone": tool("rclone"), "nixpacks": tool("nixpacks"),
        "buildpacks": tool("pack"), "railpack": tool("railpack"), "traefik": tool("traefik"),
        "isDokployNetworkInstalled": get("network").is_some(),
        "isSwarmInstalled": get("swarm").is_some(),
        "isMainDirectoryInstalled": get("directory").is_some(),
        "privilegeMode": get("privilege").unwrap_or("none"),
        "dockerGroupMember": get("group").is_some(),
    })
}

async fn generate(
    app: &App,
    actor: &Actor,
    i: &Input,
    input: &Map<String, Value>,
) -> AppResult<Value> {
    api::allow(actor, "server.create", "", i)?;
    let name = i.text("name");
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return bad("Give the server a name of at most 100 characters.");
    }
    let kind = match i.text("serverType").as_str() {
        "" | "deploy" => "deploy",
        "build" => "build",
        _ => return bad("The server type is deploy or build."),
    };
    if !crypto::ssh_ready() {
        return bad("Set a strong BETTER_AUTH_SECRET and encryption key before connecting.");
    }
    let key_id = random(21);
    let key =
        PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).map_err(anyhow::Error::from)?;
    let private = key
        .to_openssh(LineEnding::LF)
        .map_err(anyhow::Error::from)?;
    let public = key.public_key().to_openssh().map_err(anyhow::Error::from)?;
    let line = format!(
        "no-agent-forwarding,no-port-forwarding,no-X11-forwarding {public} opendeploy-{key_id}"
    );
    let (id, secret) = (random(21), random(43));
    let mut tx = app.pool.begin().await?;
    sqlx::query(
        r#"insert into "ssh-key" ("sshKeyId","privateKey","publicKey",name,"createdAt","organizationId")
           values ($1,$2,$3,$4,$5,$6)"#,
    )
    .bind(&key_id)
    .bind(crypto::encrypt_ssh(&private)?)
    .bind(&line)
    .bind(name)
    .bind(now_iso())
    .bind(&actor.org_id)
    .execute(&mut *tx)
    .await?;
    let expires: i64 = sqlx::query_scalar(
        "insert into opendeploy.server_connect
           (id, secret_hash, ssh_key_id, organization_id, user_id, server_type, cleanup, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(secs => $8))
         returning extract(epoch from expires_at)::bigint",
    )
    .bind(&id)
    .bind(Sha256::digest(&secret).to_vec())
    .bind(&key_id)
    .bind(&actor.org_id)
    .bind(&actor.id)
    .bind(kind)
    .bind(input.get("enableDockerCleanup") != Some(&false.into()))
    .bind(LIFETIME as f64)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json!({"token": format!("{id}{secret}"), "sshKeyId": key_id, "expiresAt": expires}))
}

async fn status(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    api::allow(actor, "server.create", "", i)?;
    let found: Option<Value> = sqlx::query_scalar(
        r#"select jsonb_build_object('serverId', "serverId", 'name', name, 'ipAddress', "ipAddress")
           from server where "sshKeyId" = $1 and "organizationId" = $2 limit 1"#,
    )
    .bind(i.text("sshKeyId"))
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?;
    Ok(found.unwrap_or(Value::Null))
}

async fn setup_log(app: &App, actor: &Actor, server: &str, i: &Input) -> AppResult<Value> {
    api::allow(actor, "server.one", server, i)?;
    let (view, _) = servers::reach(app, actor, server).await?;
    let row = sqlx::query(
        "select output, status from opendeploy.job
         where organization_id = $1 and title = any($2) order by created_at desc limit 1",
    )
    .bind(&actor.org_id)
    .bind([
        format!("Prepare {}", view.name),
        format!("Set up {}", view.name),
    ])
    .fetch_optional(&app.pool)
    .await?;
    Ok(match row {
        None => Value::Null,
        Some(row) => {
            let status = match row.get::<String, _>(1).as_str() {
                "running" => "running",
                "done" => "done",
                _ => "error",
            };
            json!({"log": row.get::<Option<String>, _>(0).unwrap_or_default(), "status": status})
        }
    })
}

struct Command {
    id: String,
    ssh_key: String,
    public_key: String,
    organization: String,
    user: String,
    kind: String,
    cleanup: bool,
    used: bool,
    expired: bool,
}

/// Looks a token up. A wrong one counts against the address it came from.
async fn resolve(app: &App, ip: IpAddr, token: &str) -> AppResult<Command> {
    app.logins.connect_allowed(ip)?;
    let found = match (token.len() == 64 && token.is_ascii()).then(|| token.split_at(21)) {
        Some((id, secret)) => {
            sqlx::query(
                r#"select c.secret_hash, c.ssh_key_id, k."publicKey", c.organization_id, c.user_id,
                          c.server_type, c.cleanup, c.used_at is not null, c.expires_at <= now()
                   from opendeploy.server_connect c
                   join "ssh-key" k on k."sshKeyId" = c.ssh_key_id and k."organizationId" = c.organization_id
                   where c.id = $1"#,
            )
            .bind(id)
            .fetch_optional(&app.pool)
            .await?
            .filter(|row| same(&row.get::<Vec<u8>, _>(0), &Sha256::digest(secret)))
            .map(|row| Command {
                id: id.into(),
                ssh_key: row.get(1),
                public_key: row.get(2),
                organization: row.get(3),
                user: row.get(4),
                kind: row.get(5),
                cleanup: row.get(6),
                used: row.get(7),
                expired: row.get(8),
            })
        }
        None => None,
    };
    found.ok_or_else(|| {
        app.logins.connect_failed(ip);
        AppError::BadRequest(INVALID.into())
    })
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

impl Command {
    fn refused(&self) -> Option<(StatusCode, &'static str)> {
        if self.used {
            Some((
                StatusCode::CONFLICT,
                "This command was already used. Generate a new one in OpenDeploy.",
            ))
        } else if self.expired {
            Some((
                StatusCode::GONE,
                "This command expired. Generate a new one in OpenDeploy.",
            ))
        } else {
            None
        }
    }
}

fn text(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

fn error_script(message: &str) -> String {
    format!(
        "#!/usr/bin/env bash\necho '{}' >&2\nexit 1\n",
        message.replace('\'', "")
    )
}

/// The address goes into a script that root runs, so only the characters of a host pass.
fn register_url(headers: &HeaderMap, token: &str, setup: bool) -> Option<String> {
    let first = |name: &str| {
        let value = headers.get(name)?.to_str().ok()?;
        value.split(',').next().map(str::trim)
    };
    let proto = match first("x-forwarded-proto") {
        Some("https") => "https",
        _ => "http",
    };
    let host = first("x-forwarded-host").or_else(|| first("host"))?;
    let plain = !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".:[]-".contains(c));
    let query = if setup { "?setup=true" } else { "" };
    (plain && token.chars().all(|c| c.is_ascii_alphanumeric()))
        .then(|| format!("{proto}://{host}/api/connect/{token}{query}"))
}

fn connect_script(public_key: &str, url: &str) -> Option<String> {
    let key = public_key.trim();
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "+/=@._,- ".contains(c))
    {
        return None;
    }
    Some(format!(
        r#"#!/usr/bin/env bash
set -euo pipefail
main() {{
  if [ "$(id -u)" -ne 0 ]; then
    echo "Run this command as root (with sudo)." >&2
    exit 1
  fi
  if ! command -v sshd >/dev/null && [ ! -x /usr/sbin/sshd ]; then
    echo "This server has no SSH server. Install openssh-server and run the command again." >&2
    exit 1
  fi
  local keys=/root/.ssh/authorized_keys
  mkdir -p /root/.ssh
  chmod 700 /root/.ssh
  touch "$keys"
  chmod 600 "$keys"
  if [ -s "$keys" ] && [ -n "$(tail -c1 "$keys")" ]; then echo >> "$keys"; fi
  grep -qxF '{key}' "$keys" || echo '{key}' >> "$keys"
  restorecon -R /root/.ssh 2>/dev/null || true
  local port body code
  port=$(sshd -T 2>/dev/null | awk '$1 == "port" {{ print $2; exit }}' || true)
  body=$(mktemp)
  # IPv4 first: the address this request comes from is the one that SSH connects to.
  code=$(curl -4 -sS -o "$body" -w '%{{http_code}}' --data "port=${{port:-22}}" '{url}' 2>/dev/null) ||
    code=$(curl -sS -o "$body" -w '%{{http_code}}' --data "port=${{port:-22}}" '{url}') ||
    {{ echo "Could not reach OpenDeploy." >&2; rm -f "$body"; exit 1; }}
  cat "$body"; echo
  rm -f "$body"
  [ "$code" = "200" ] || exit 1
}}
main "$@"
"#
    ))
}

#[derive(serde::Deserialize)]
pub struct Options {
    setup: Option<String>,
}

/// Always 200: the command runs `curl -f`, which would hide the reason from the person.
pub async fn script(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
    Query(options): Query<Options>,
    headers: HeaderMap,
) -> Response {
    let ip = crate::auth::client_ip(peer.ip(), &headers);
    let setup = options.setup.as_deref() == Some("true");
    let script = async {
        let command = resolve(&app, ip, &token).await?;
        if let Some((_, reason)) = command.refused() {
            return bad(reason);
        }
        register_url(&headers, &token, setup)
            .and_then(|url| connect_script(&command.public_key, &url))
            .ok_or_else(|| {
                AppError::BadRequest(
                    "OpenDeploy was opened under an address it cannot use here.".into(),
                )
            })
    }
    .await;
    let body = script.unwrap_or_else(|error| match error {
        AppError::BadRequest(message) => error_script(&message),
        error => {
            tracing::error!("the connect script could not be made: {error:?}");
            error_script("OpenDeploy could not prepare this command. Try again in a moment.")
        }
    });
    text(StatusCode::OK, body)
}

fn usable(ip: IpAddr) -> bool {
    !(ip.is_loopback() || ip.is_unspecified() || ip.is_multicast())
}

pub async fn register(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
    Query(options): Query<Options>,
    headers: HeaderMap,
    body: String,
) -> Response {
    let ip = crate::auth::client_ip(peer.ip(), &headers).to_canonical();
    let port = body.strip_prefix("port=").map_or(Some(22), |p| {
        p.trim().parse::<u16>().ok().filter(|p| *p > 0)
    });
    let setup = options.setup.as_deref() == Some("true");
    let done = async {
        let command = resolve(&app, ip, &token).await?;
        if let Some((status, reason)) = command.refused() {
            return Ok((status, reason.to_string()));
        }
        let Some(port) = port else {
            return bad("The SSH port that was reported is not valid.");
        };
        if !usable(ip) {
            return bad("Could not detect the address of this server.");
        }
        add(&app, &command, ip, port, setup).await
    }
    .await;
    match done {
        Ok((status, message)) => text(status, message),
        Err(AppError::BadRequest(message)) => text(StatusCode::BAD_REQUEST, message),
        Err(AppError::Forbidden(message)) => text(StatusCode::FORBIDDEN, message.into()),
        Err(error) => {
            tracing::error!("a server could not be registered: {error:?}");
            text(
                StatusCode::INTERNAL_SERVER_ERROR,
                "OpenDeploy could not register this server.".into(),
            )
        }
    }
}

async fn author(app: &App, command: &Command) -> AppResult<Actor> {
    const GONE: AppError =
        AppError::Forbidden("The person who made this command can no longer add servers.");
    let email: Option<String> = sqlx::query_scalar(r#"select email from "user" where id = $1"#)
        .bind(&command.user)
        .fetch_optional(&app.pool)
        .await?;
    let session = Session {
        id: command.user.clone(),
        email: email.ok_or(GONE)?,
        token: String::new(),
    };
    let user = User::load(app, session, Some(&command.organization))
        .await
        .map_err(|_| GONE)?;
    let limits = access::limits(app, &user.id, &user.org_id, &user.role).await?;
    let actor = Actor { user, limits };
    api::allow(&actor, "server.create", "", &Input::new(Map::new())).map_err(|_| GONE)?;
    Ok(actor)
}

async fn add(
    app: &App,
    command: &Command,
    ip: IpAddr,
    port: u16,
    setup: bool,
) -> AppResult<(StatusCode, String)> {
    let actor = author(app, command).await?;
    let id = random(21);
    let address = ip.to_string();
    let mut tx = app.pool.begin().await?;
    let claimed = sqlx::query(
        "update opendeploy.server_connect set used_at = now()
         where id = $1 and used_at is null and expires_at > now()",
    )
    .bind(&command.id)
    .execute(&mut *tx)
    .await?;
    if claimed.rows_affected() == 0 {
        return Ok((
            StatusCode::CONFLICT,
            "This command was already used or has expired.".into(),
        ));
    }
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 724003))")
        .bind(format!("{}:{address}:{port}", command.organization))
        .execute(&mut *tx)
        .await?;
    let exists: bool = sqlx::query_scalar(
        r#"select exists(select 1 from server where "organizationId"=$1 and "ipAddress"=$2 and port=$3)"#,
    )
    .bind(&command.organization)
    .bind(&address)
    .bind(i32::from(port))
    .fetch_one(&mut *tx)
    .await?;
    if exists {
        return bad("This server is already connected.");
    }
    let name: String = sqlx::query_scalar(
        r#"insert into server ("serverId",name,"ipAddress",port,username,"appName","createdAt","organizationId","sshKeyId","serverType","enableDockerCleanup")
           select $1,k.name,$2,$3,'root',$4,$5,$6,$7,$8::"serverType",$9
           from "ssh-key" k where k."sshKeyId" = $7
           returning name"#,
    )
    .bind(&id)
    .bind(&address)
    .bind(i32::from(port))
    .bind(app_name("server"))
    .bind(now_iso())
    .bind(&command.organization)
    .bind(&command.ssh_key)
    .bind(&command.kind)
    .bind(command.cleanup)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::info!(server = %id, user = %actor.id, "a server connected itself");
    let next = if !setup {
        "Go back to OpenDeploy to complete the setup."
    } else {
        match servers::api_prepare(app, &actor, &id).await {
            Ok(_) => {
                "OpenDeploy is installing Docker and the rest of its requirements now. Go back to OpenDeploy to follow the progress."
            }
            Err(error) => {
                tracing::warn!(server = %id, "the setup could not start: {error:?}");
                "The setup could not start by itself. Go back to OpenDeploy to complete it."
            }
        }
    };
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    Ok((
        StatusCode::OK,
        format!("Server \"{name}\" is connected. {next}"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_host_reaches_the_script() {
        let mut headers = HeaderMap::new();
        headers.insert("host", "10.0.0.2:3000".parse().unwrap());
        assert_eq!(
            register_url(&headers, "abc1", true).unwrap(),
            "http://10.0.0.2:3000/api/connect/abc1?setup=true"
        );
        assert!(register_url(&headers, "a'b", false).is_none());
        headers.insert("x-forwarded-host", "x';id;'".parse().unwrap());
        assert!(register_url(&headers, "abc1", false).is_none());
    }

    #[test]
    fn the_script_carries_the_key_and_refuses_quotes() {
        let script = connect_script(
            "no-port-forwarding,no-X11-forwarding ssh-ed25519 AAAA+/= opendeploy-a",
            "http://h/api/connect/t",
        )
        .unwrap();
        assert!(script.contains("grep -qxF 'no-port-forwarding"));
        assert!(script.contains("%{http_code}"));
        assert!(connect_script("ssh-ed25519 AAAA ' rm", "http://h/api/connect/t").is_none());
    }

    #[test]
    fn validation_has_the_shape_the_interface_reads() {
        let v = validation("privilege=root\ndocker=29.1.3\nswarm=yes\n");
        assert_eq!(v["docker"], json!({"enabled": true, "version": "29.1.3"}));
        assert_eq!(v["traefik"]["enabled"], false);
        assert_eq!(v["isSwarmInstalled"], true);
        assert_eq!(v["privilegeMode"], "root");
    }

    #[test]
    fn compares_whole_digests() {
        assert!(same(b"abc", b"abc"));
        assert!(!same(b"abc", b"abd"));
        assert!(!same(b"abc", b"ab"));
    }
}
