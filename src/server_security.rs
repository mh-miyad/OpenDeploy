//! The security tabs of a server: fail2ban, open ports, SSH and who is signed in.
//! Everything that reaches a shell is parsed into a narrow type first.

use std::collections::{BTreeMap, HashMap};
use std::net::IpAddr;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use russh::keys::{HashAlg, decode_secret_key};
use serde_json::{Map, Value, json};
use sqlx::Row;

use crate::access::Actor;
use crate::error::{AppError, AppResult, bad};
use crate::exec::{Input, QUICK, Target};
use crate::util::{quote, random};
use crate::{App, servers};

const SUDO: &str = r#"SUDO=""; if [ "$(id -u)" -ne 0 ]; then SUDO="sudo -n"; fi"#;
const JAIL_CONFIG: &str = "/etc/fail2ban/jail.d/opendeploy.local";
const DAEMON_CONFIG: &str = "/etc/fail2ban/fail2ban.d/opendeploy.local";
const BACKEND_CONFIG: &str = "/etc/fail2ban/jail.d/opendeploy-backend.local";
/// The interface knows the jail of hand-made bans by this name.
const MANUAL_JAIL: &str = "dokploy-manual";
const DROPIN: &str = "/etc/ssh/sshd_config.d/00-opendeploy.conf";
const DROPIN_BACKUP: &str = "/etc/ssh/sshd_config.d/.00-opendeploy.conf.prev";
const MAIN_BACKUP: &str = "/etc/ssh/sshd_config.opendeploy.bak";
const PENDING: &str = "/run/opendeploy-ssh-pending";
const REVERT_AFTER: u64 = 60;
const INSTALL: Duration = Duration::from_secs(10 * 60);

/// Runs `script` as the login user; it uses `$SUDO` where it needs root.
async fn run(target: &Target, script: &str, limit: Duration) -> AppResult<String> {
    let command = format!("sh -c {}", quote(&format!("{SUDO}\n{script}")));
    let out = target.run(&command, Input::None, None, limit).await?;
    if out.code == 0 {
        return Ok(out.stdout);
    }
    match out.stderr.lines().rev().find(|l| !l.trim().is_empty()) {
        Some(reason) => bad(reason.trim()),
        None => bad(format!("The command failed (exit code {}).", out.code)),
    }
}

fn sections(output: &str) -> HashMap<String, Vec<String>> {
    let mut all: HashMap<String, Vec<String>> = HashMap::new();
    let mut current = None;
    for line in output.lines() {
        if let Some(name) = line.strip_prefix("<<") {
            current = Some(name.to_string());
            all.entry(name.to_string()).or_default();
        } else if let Some(name) = &current
            && !line.trim().is_empty()
        {
            all.entry(name.clone()).or_default().push(line.into());
        }
    }
    all
}

fn pairs(lines: Option<&Vec<String>>) -> HashMap<&str, &str> {
    lines
        .into_iter()
        .flatten()
        .filter_map(|l| l.split_once('='))
        .collect()
}

fn ip(text: &str) -> AppResult<IpAddr> {
    text.parse()
        .or_else(|_| bad("That is not a valid IP address."))
}

/// A single address or a network, written the way the standard library writes it.
fn network(text: &str) -> AppResult<String> {
    let Some((address, bits)) = text.split_once('/') else {
        return Ok(ip(text)?.to_string());
    };
    let address = ip(address)?;
    let most = if address.is_ipv4() { 32 } else { 128 };
    match bits.parse::<u8>() {
        Ok(n) if n <= most && bits.bytes().all(|b| b.is_ascii_digit()) => {
            Ok(format!("{address}/{n}"))
        }
        _ => bad("That is not a valid network."),
    }
}

fn jail(text: &str) -> AppResult<&str> {
    let fine = !text.is_empty()
        && !text.starts_with('-')
        && text.len() <= 64
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
    if !fine {
        return bad("That is not a valid jail name.");
    }
    Ok(text)
}

fn terminal(text: &str) -> AppResult<&str> {
    let number = text
        .strip_prefix("pts/")
        .or_else(|| text.strip_prefix("tty"));
    if !number
        .is_some_and(|n| !n.is_empty() && n.len() <= 5 && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return bad("That is not a terminal of an SSH session.");
    }
    Ok(text)
}

fn fingerprint(text: &str) -> AppResult<&str> {
    let fine = text.strip_prefix("SHA256:").is_some_and(|f| {
        f.len() == 43
            && f.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
    });
    if !fine {
        return bad("That is not a valid key fingerprint.");
    }
    Ok(text)
}

fn integer(
    input: &Map<String, Value>,
    field: &str,
    range: std::ops::RangeInclusive<i64>,
) -> AppResult<i64> {
    match input.get(field).and_then(Value::as_i64) {
        Some(n) if range.contains(&n) => Ok(n),
        _ => bad(format!(
            "{field} must be between {} and {}.",
            range.start(),
            range.end()
        )),
    }
}

struct Machine {
    target: Target,
    username: String,
    port: i64,
    /// The keys OpenDeploy itself signs in with on this machine and account.
    own: Vec<String>,
    /// The address of the control panel as the settings have it.
    panel: Option<String>,
}

async fn machine(app: &App, actor: &Actor, id: &str, change: bool) -> AppResult<Machine> {
    let (_, target) = if change {
        servers::open(app, actor, id).await?
    } else {
        servers::reach(app, actor, id).await?
    };
    let (mut username, mut port) = ("root".to_string(), 22);
    let mut own = Vec::new();
    if let Target::Remote(remote) = &target {
        username = remote.user.clone();
        port = remote.port.into();
        // Other entries for the same account would be cut off just as much.
        let keys: Vec<String> = sqlx::query_scalar(
            r#"select k."privateKey" from server s join "ssh-key" k on k."sshKeyId" = s."sshKeyId"
               where s."ipAddress" = $1 and s.username = $2 and s.port = $3"#,
        )
        .bind(&remote.host)
        .bind(&remote.user)
        .bind(i32::from(remote.port))
        .fetch_all(&app.pool)
        .await?;
        let mut all: Vec<String> = keys
            .iter()
            .filter_map(|k| crate::crypto::decrypt_ssh(k).ok())
            .collect();
        all.push(remote.private_key.clone());
        own = all.iter().filter_map(|k| key_fingerprint(k)).collect();
        if key_fingerprint(&remote.private_key).is_none() {
            return bad("The SSH key of this server cannot be read.");
        }
    }
    let panel: Option<String> =
        sqlx::query(r#"select "serverIp" from "webServerSettings" limit 1"#)
            .fetch_optional(&app.pool)
            .await?
            .and_then(|r| r.get(0));
    Ok(Machine {
        target,
        username,
        port,
        own,
        panel: panel.filter(|p| p.trim().parse::<IpAddr>().is_ok()),
    })
}

fn key_fingerprint(private: &str) -> Option<String> {
    let key = decode_secret_key(private, None).ok()?;
    Some(key.public_key().fingerprint(HashAlg::Sha256).to_string())
}

/// The addresses that must never be banned, among them the one OpenDeploy is connected from now.
async fn panel_ips(m: &Machine) -> AppResult<Vec<String>> {
    let mut all: Vec<String> = m.panel.iter().map(|p| p.trim().to_string()).collect();
    if !m.target.is_local() {
        let seen = run(&m.target, r#"echo "${SSH_CONNECTION%% *}""#, QUICK).await?;
        if let Ok(address) = seen.trim().parse::<IpAddr>() {
            all.push(address.to_canonical().to_string());
        }
    }
    all.dedup();
    Ok(all)
}

fn may_ban(address: IpAddr, panel: &[String]) -> AppResult<()> {
    let address = address.to_canonical();
    if address.is_loopback() || address.is_unspecified() {
        return bad("The server's own address cannot be banned.");
    }
    if panel.iter().any(|p| {
        p.parse::<IpAddr>()
            .is_ok_and(|p| p.to_canonical() == address)
    }) {
        return bad(
            "This is the IP of the OpenDeploy panel. Banning it would cut OpenDeploy off from the server",
        );
    }
    Ok(())
}

fn jail_config(bantime: i64, findtime: i64, maxretry: i64, ignore: &[String]) -> String {
    format!(
        "# Managed by OpenDeploy
[DEFAULT]
bantime = {bantime}
findtime = {findtime}
maxretry = {maxretry}
ignoreip = {}
banaction = __BANACTION__
banaction_allports = __BANACTION_ALLPORTS__

[sshd]
enabled = true
port = __SSH_PORT__

# Holds IPs banned by hand: never matches logs, bans on every port until unbanned
[{MANUAL_JAIL}]
enabled = true
filter =
backend = polling
logpath = /dev/null
banaction = %(banaction_allports)s
bantime = -1
",
        ignore.join(" ")
    )
}

fn parse_config(lines: &[String]) -> Option<Value> {
    if lines.is_empty() {
        return None;
    }
    let mut config = default_config();
    let mut section = "";
    for line in lines {
        let line = line.trim();
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            section = name;
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let (key, value) = (key.trim(), value.trim());
        if section != "DEFAULT" {
            continue;
        }
        match key {
            "bantime" | "findtime" | "maxretry" => {
                if let Ok(n) = value.parse::<i64>() {
                    config[key] = n.into();
                }
            }
            "ignoreip" => {
                config[key] = value
                    .split_whitespace()
                    .filter(|a| !["127.0.0.1/8", "::1"].contains(a))
                    .collect::<Vec<_>>()
                    .into();
            }
            _ => {}
        }
    }
    Some(config)
}

fn default_config() -> Value {
    json!({"bantime": 3600, "findtime": 600, "maxretry": 5, "ignoreip": []})
}

/// A line of `fail2ban-client get <jail> banip --with-time`.
fn parse_ban(jail: &str, line: &str) -> Option<Value> {
    let mut words = line.split_whitespace();
    let address = words.next()?.parse::<IpAddr>().ok()?.to_string();
    let banned = format!("{} {}", words.next()?, words.next()?);
    if words.next()? != "+" {
        return None;
    }
    let permanent = words.next()? == "-1";
    if words.next()? != "=" {
        return None;
    }
    let expires = words.collect::<Vec<_>>().join(" ");
    Some(json!({
        "ip": address, "jail": jail, "bannedAt": banned,
        "expiresAt": (!permanent).then_some(expires), "permanent": permanent,
    }))
}

async fn fail2ban_status(m: &Machine) -> AppResult<Value> {
    let output = run(
        &m.target,
        &format!(
            r#"installed=false; command -v fail2ban-client >/dev/null 2>&1 && installed=true
active=false; $SUDO systemctl is-active --quiet fail2ban 2>/dev/null && active=true
echo "<<status"
echo "installed=$installed"
echo "active=$active"
echo "<<jails"
jails=""
if [ "$active" = true ]; then
jails=$($SUDO fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr -d ' ' | tr ',' ' ')
for jail in $jails; do
  out=$($SUDO fail2ban-client status "$jail" 2>/dev/null)
  failed=$(echo "$out" | sed -n 's/.*Currently failed:[[:space:]]*//p')
  total=$(echo "$out" | sed -n 's/.*Total banned:[[:space:]]*//p')
  banned=$(echo "$out" | sed -n 's/.*Banned IP list:[[:space:]]*//p')
  echo "$jail|$failed|$total|$banned"
done
fi
echo "<<bans"
for jail in $jails; do
  $SUDO fail2ban-client get "$jail" banip --with-time 2>/dev/null | while IFS= read -r line; do
    [ -n "$line" ] && echo "$jail|$line"
  done
done
echo "<<config"
if [ -f {JAIL_CONFIG} ]; then $SUDO cat {JAIL_CONFIG}; fi"#
        ),
        QUICK,
    )
    .await?;
    let parts = sections(&output);
    let status = pairs(parts.get("status"));
    let mut bans: BTreeMap<(String, String), Value> = BTreeMap::new();
    let mut jails = Vec::new();
    for line in parts.get("jails").into_iter().flatten() {
        let mut columns = line.split('|');
        let name = columns.next().unwrap_or("").to_string();
        let number = |t: Option<&str>| t.and_then(|t| t.trim().parse::<u64>().ok()).unwrap_or(0);
        let failed = number(columns.next());
        let total = number(columns.next());
        let banned: Vec<&str> = columns.next().unwrap_or("").split_whitespace().collect();
        for address in &banned {
            bans.insert(
                (name.clone(), address.to_string()),
                json!({"ip": address, "jail": name, "bannedAt": null, "expiresAt": null, "permanent": false}),
            );
        }
        jails.push(json!({"name": name, "currentlyFailed": failed, "currentlyBanned": banned.len(), "totalBanned": total}));
    }
    for line in parts.get("bans").into_iter().flatten() {
        let Some((jail, rest)) = line.split_once('|') else {
            continue;
        };
        if let Some(ban) = parse_ban(jail, rest) {
            let address = ban["ip"].as_str().unwrap_or("").to_string();
            bans.insert((jail.into(), address), ban);
        }
    }
    let config = parse_config(parts.get("config").map_or(&[], Vec::as_slice));
    Ok(json!({
        "installed": status.get("installed") == Some(&"true"),
        "active": status.get("active") == Some(&"true"),
        "managedByDokploy": config.is_some(),
        "config": config.unwrap_or_else(default_config),
        "jails": jails,
        "bans": bans.into_values().collect::<Vec<_>>(),
        "panelIps": panel_ips(m).await?,
    }))
}

async fn configure_fail2ban(m: &Machine, input: &Map<String, Value>) -> AppResult<()> {
    let bantime = match input.get("bantime").and_then(Value::as_i64) {
        Some(-1) => -1,
        _ => integer(input, "bantime", 60..=31_536_000)?,
    };
    let findtime = integer(input, "findtime", 60..=86_400)?;
    let maxretry = integer(input, "maxretry", 1..=100)?;
    let extra = input
        .get("ignoreip")
        .and_then(Value::as_array)
        .filter(|l| l.len() <= 50);
    let Some(extra) = extra else {
        return bad("The ignore list must have at most 50 addresses.");
    };
    let mut ignore = vec!["127.0.0.1/8".to_string(), "::1".to_string()];
    ignore.extend(panel_ips(m).await?);
    for entry in extra {
        ignore.push(network(entry.as_str().unwrap_or(""))?);
    }
    let mut seen = std::collections::HashSet::new();
    ignore.retain(|a| seen.insert(a.clone()));
    let jail = STANDARD.encode(jail_config(bantime, findtime, maxretry, &ignore));
    // The default purge after a day would drop permanent bans at the next restart.
    let daemon = STANDARD.encode("# Managed by OpenDeploy\n[Definition]\ndbpurgeage = 3650d\n");
    run(
        &m.target,
        &format!(
            r#"set -e
if ! command -v fail2ban-client >/dev/null 2>&1; then
  OS_TYPE=$(grep -w ID /etc/os-release | cut -d= -f2 | tr -d '"')
  case "$OS_TYPE" in
  ubuntu|debian|raspbian|pop|linuxmint|zorin)
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y fail2ban python3-systemd >/dev/null ;;
  centos|fedora|rhel|ol|rocky|almalinux|amzn)
    $SUDO dnf install -y epel-release >/dev/null 2>&1 || true
    $SUDO dnf install -y fail2ban >/dev/null ;;
  arch|archarm) $SUDO pacman -Sy --noconfirm --needed fail2ban >/dev/null ;;
  sles|opensuse-leap|opensuse-tumbleweed) $SUDO zypper install -y fail2ban >/dev/null ;;
  *) echo "Fail2ban installation is not supported on $OS_TYPE" >&2; exit 1 ;;
  esac
fi
SSHD=$(command -v sshd || echo /usr/sbin/sshd)
SSH_PORT=$($SUDO "$SSHD" -T 2>/dev/null | awk '/^port /{{print $2; exit}}')
if command -v nft >/dev/null 2>&1; then
  BAN=nftables; ALL='nftables[type=allports]'
elif command -v iptables >/dev/null 2>&1; then
  BAN=iptables-multiport; ALL=iptables-allports
else
  echo "Neither nftables nor iptables is installed, Fail2ban can't block IPs" >&2; exit 1
fi
$SUDO mkdir -p /etc/fail2ban/jail.d /etc/fail2ban/fail2ban.d
$SUDO rm -f /etc/fail2ban/jail.d/opendeploy.conf
echo '{jail}' | base64 -d | sed -e "s/__SSH_PORT__/${{SSH_PORT:-22}}/" -e "s/__BANACTION_ALLPORTS__/$ALL/" -e "s/__BANACTION__/$BAN/" | $SUDO tee {JAIL_CONFIG} >/dev/null
echo '{daemon}' | base64 -d | $SUDO tee {DAEMON_CONFIG} >/dev/null
if [ ! -f /var/log/auth.log ] && [ ! -f /var/log/secure ]; then
  printf '[sshd]\nbackend = systemd\n' | $SUDO tee {BACKEND_CONFIG} >/dev/null
else
  $SUDO rm -f {BACKEND_CONFIG}
fi
$SUDO systemctl enable fail2ban >/dev/null 2>&1 || true
$SUDO systemctl restart fail2ban
i=0
until $SUDO fail2ban-client ping >/dev/null 2>&1; do
  i=$((i+1)); [ "$i" -lt 15 ] || {{ echo "Fail2ban did not start with this configuration" >&2; exit 1; }}
  sleep 1
done"#
        ),
        INSTALL,
    )
    .await?;
    Ok(())
}

async fn ban(m: &Machine, address: &str) -> AppResult<()> {
    let address = ip(address)?;
    may_ban(address, &panel_ips(m).await?)?;
    run(
        &m.target,
        &format!(
            r#"if ! $SUDO fail2ban-client status {MANUAL_JAIL} >/dev/null 2>&1; then
  echo "Save the Fail2ban configuration from OpenDeploy before banning IPs manually" >&2; exit 1
fi
$SUDO fail2ban-client set {MANUAL_JAIL} banip {} >/dev/null"#,
            quote(&address.to_string())
        ),
        QUICK,
    )
    .await?;
    Ok(())
}

fn port_risk(protocol: &str, port: u16) -> (Option<&'static str>, &'static str) {
    let (label, risk) = match (protocol, port) {
        ("tcp", 22) => ("SSH", "info"),
        ("tcp", 80) => ("HTTP (Traefik)", "info"),
        ("tcp", 443) => ("HTTPS (Traefik)", "info"),
        ("udp", 443) => ("HTTP/3 (Traefik)", "info"),
        ("tcp", 2375) => ("Docker API (unencrypted)", "critical"),
        ("tcp", 2376) => ("Docker API (TLS)", "high"),
        ("tcp", 2377) => ("Docker Swarm management", "high"),
        ("tcp" | "udp", 7946) => ("Docker Swarm node communication", "high"),
        ("udp", 4789) => ("Docker Swarm overlay network (VXLAN)", "high"),
        ("tcp", 8080) => ("Traefik dashboard", "high"),
        ("tcp", 5432) => ("PostgreSQL", "high"),
        ("tcp", 3306) => ("MySQL / MariaDB", "high"),
        ("tcp", 27017) => ("MongoDB", "high"),
        ("tcp", 6379) => ("Redis", "high"),
        ("tcp", 4500) => ("Dokploy monitoring", "info"),
        _ => return (None, "medium"),
    };
    (Some(label), risk)
}

/// Names by `protocol/port` from `docker ps` and `docker service ls`.
fn docker_ports(lines: &[String], into: &mut HashMap<String, String>) {
    for line in lines {
        let Some((name, ports)) = line.split_once('\t') else {
            continue;
        };
        for entry in ports.split(',') {
            let Some((outside, inside)) = entry.trim().split_once("->") else {
                continue;
            };
            let port = outside.rsplit(':').next().unwrap_or("");
            if let Some((_, protocol)) = inside.split_once('/') {
                into.insert(format!("{protocol}/{port}"), name.into());
            }
        }
    }
}

fn parse_ports(sockets: &[String], names: &HashMap<String, String>) -> Vec<Value> {
    let mut found: BTreeMap<(u8, u16, String), (Vec<String>, Option<String>)> = BTreeMap::new();
    for line in sockets {
        let columns: Vec<&str> = line.split_whitespace().collect();
        let (Some(&protocol), Some(&local)) = (columns.first(), columns.get(4)) else {
            continue;
        };
        if !matches!(protocol, "tcp" | "udp") {
            continue;
        }
        let Some((host, port)) = local.rsplit_once(':') else {
            continue;
        };
        let host = host.trim_matches(['[', ']']);
        let host = host.split('%').next().unwrap_or(host);
        let Ok(port) = port.parse::<u16>() else {
            continue;
        };
        if host.starts_with("127.") || host == "::1" || host == "localhost" {
            continue;
        }
        let process = line
            .split_once("users:((\"")
            .and_then(|(_, rest)| rest.split_once('"'))
            .map(|(name, _)| name.to_string());
        let order = match port_risk(protocol, port).1 {
            "critical" => 0,
            "high" => 1,
            "medium" => 2,
            _ => 3,
        };
        let entry = found
            .entry((order, port, protocol.into()))
            .or_insert_with(|| (Vec::new(), process));
        if !entry.0.iter().any(|h| h == host) {
            entry.0.push(host.into());
        }
    }
    found
        .into_iter()
        .map(|((_, port, protocol), (addresses, process))| {
            let (label, risk) = port_risk(&protocol, port);
            let docker = names.get(&format!("{protocol}/{port}"));
            json!({"protocol": protocol, "port": port, "addresses": addresses, "process": process,
                   "dockerName": docker, "label": label, "risk": risk})
        })
        .collect()
}

async fn exposed_ports(m: &Machine) -> AppResult<Value> {
    let output = run(
        &m.target,
        r#"echo "<<ss"
$SUDO ss -H -tulpn 2>/dev/null || true
echo "<<containers"
$SUDO docker ps --format '{{.Names}}\t{{.Ports}}' 2>/dev/null || true
echo "<<services"
$SUDO docker service ls --format '{{.Name}}\t{{.Ports}}' 2>/dev/null || true
echo "<<ufw"
if command -v ufw >/dev/null 2>&1; then
  echo "installed=true"
  $SUDO ufw status verbose 2>/dev/null | grep -q "^Status: active" && echo "active=true" || echo "active=false"
  echo "defaultIncoming=$($SUDO ufw status verbose 2>/dev/null | awk '/^Default:/ { print $2; exit }')"
else
  echo "installed=false"
fi"#,
        QUICK,
    )
    .await?;
    let parts = sections(&output);
    let mut names = HashMap::new();
    for key in ["services", "containers"] {
        docker_ports(parts.get(key).map_or(&[], Vec::as_slice), &mut names);
    }
    let ufw = pairs(parts.get("ufw"));
    Ok(json!({
        "ports": parse_ports(parts.get("ss").map_or(&[], Vec::as_slice), &names),
        "ufw": {
            "installed": ufw.get("installed") == Some(&"true"),
            "active": ufw.get("active") == Some(&"true"),
            "defaultIncoming": ufw.get("defaultIncoming").filter(|d| !d.is_empty()),
        },
    }))
}

async fn pending_updates(m: &Machine) -> AppResult<Value> {
    let output = run(
        &m.target,
        r#"APT_OK=true
APT_OUT=""
if command -v apt-get >/dev/null 2>&1; then
  APT_OUT=$(apt list --upgradable 2>/dev/null) || APT_OK=false
fi
echo "<<status"
command -v apt-get >/dev/null 2>&1 && echo "supported=true" || echo "supported=false"
[ -f /var/run/reboot-required ] && echo "rebootRequired=true" || echo "rebootRequired=false"
echo "checkSucceeded=$APT_OK"
echo "listsUpdatedAt=$(find /var/lib/apt/lists -maxdepth 1 -type f -name '*Packages*' -printf '%T@\n' 2>/dev/null | sort -n | tail -n 1 | cut -d. -f1)"
echo "<<pending"
printf '%s\n' "$APT_OUT" | grep -- "-security" | cut -d/ -f1 || true
echo "<<reboot"
sort -u /var/run/reboot-required.pkgs 2>/dev/null || true"#,
        INSTALL,
    )
    .await?;
    let parts = sections(&output);
    let status = pairs(parts.get("status"));
    let is = |key| status.get(key) == Some(&"true");
    Ok(json!({
        "supported": is("supported"),
        "rebootRequired": is("rebootRequired"),
        "checkSucceeded": is("checkSucceeded"),
        "listsUpdatedAt": status.get("listsUpdatedAt").and_then(|t| t.parse::<u64>().ok()).map(|t| t * 1000),
        "pendingSecurityUpdates": parts.get("pending").cloned().unwrap_or_default(),
        "rebootRequiredBy": parts.get("reboot").cloned().unwrap_or_default(),
    }))
}

struct Ssh {
    port: Option<i64>,
    password: bool,
    root_login: &'static str,
    max_tries: i64,
    pubkey: bool,
    managed: bool,
    keys: Vec<Value>,
}

/// One line of `ssh-keygen -l`: bits, fingerprint, comment and type.
fn parse_key(line: &str, own: &[String]) -> Option<Value> {
    let (number, details) = line.split_once('|')?;
    let (bits, rest) = details.split_once(' ')?;
    let (print, rest) = rest.split_once(' ')?;
    let (comment, kind) = rest.rsplit_once(" (")?;
    Some(json!({
        "line": number.parse::<u64>().ok()?,
        "bits": bits.parse::<u64>().ok()?,
        "fingerprint": print,
        "comment": if comment == "no comment" { "" } else { comment },
        "type": kind.strip_suffix(')')?,
        "usedByDokploy": own.iter().any(|o| o == print),
    }))
}

async fn read_ssh(m: &Machine) -> AppResult<Ssh> {
    let output = run(
        &m.target,
        &format!(
            r#"SSHD=$(command -v sshd || echo /usr/sbin/sshd)
echo "<<sshd"
$SUDO "$SSHD" -T 2>/dev/null | grep -Ei '^(port|permitrootlogin|passwordauthentication|pubkeyauthentication|maxauthtries) ' || true
echo "<<dropin"
[ -f {DROPIN} ] && echo "present=true" || echo "present=false"
echo "<<keys"
f="$HOME/.ssh/authorized_keys"
if [ -f "$f" ]; then
  i=0
  while IFS= read -r line || [ -n "$line" ]; do
    i=$((i+1))
    case "$line" in ''|'#'*) continue ;; esac
    fp=$(printf '%s\n' "$line" | ssh-keygen -lf /dev/stdin 2>/dev/null) || continue
    printf '%s|%s\n' "$i" "$fp"
  done < "$f"
fi"#
        ),
        QUICK,
    )
    .await?;
    let parts = sections(&output);
    let effective: HashMap<String, &str> = parts
        .get("sshd")
        .into_iter()
        .flatten()
        .filter_map(|l| l.trim().split_once(' '))
        .map(|(k, v)| (k.to_ascii_lowercase(), v.trim()))
        .collect();
    if effective.is_empty() {
        return bad("The SSH settings of this server cannot be read.");
    }
    let value = |key: &str| effective.get(key).copied().unwrap_or("");
    Ok(Ssh {
        port: value("port").parse().ok(),
        password: value("passwordauthentication") == "yes",
        root_login: match value("permitrootlogin") {
            "yes" => "yes",
            "no" => "no",
            _ => "prohibit-password",
        },
        max_tries: value("maxauthtries").parse().unwrap_or(6),
        pubkey: value("pubkeyauthentication") != "no",
        managed: pairs(parts.get("dropin")).get("present") == Some(&"true"),
        keys: parts
            .get("keys")
            .into_iter()
            .flatten()
            .filter_map(|l| parse_key(l, &m.own))
            .collect(),
    })
}

async fn ssh_security(m: &Machine) -> AppResult<Value> {
    let ssh = read_ssh(m).await?;
    Ok(json!({
        "username": m.username,
        "port": ssh.port.unwrap_or(m.port),
        "settings": {
            "passwordAuthentication": ssh.password,
            "permitRootLogin": ssh.root_login,
            "maxAuthTries": ssh.max_tries,
        },
        "pubkeyAuthentication": ssh.pubkey,
        "managedByDokploy": ssh.managed,
        "authorizedKeys": ssh.keys,
    }))
}

/// Refuses settings after which nobody could sign in any more.
fn may_apply(
    username: &str,
    password: bool,
    root_login: &str,
    pubkey: bool,
    keys: usize,
) -> AppResult<()> {
    if username == "root" && root_login == "no" {
        return bad(
            "OpenDeploy connects to this server as root. Use 'prohibit-password' instead of disabling root login, or connect with a sudo user first",
        );
    }
    if !password && (keys == 0 || !pubkey) {
        return bad(
            "Password sign-in cannot be turned off: there is no authorized SSH key to sign in with instead.",
        );
    }
    Ok(())
}

async fn update_ssh(m: &Machine, input: &Map<String, Value>) -> AppResult<()> {
    let Some(password) = input.get("passwordAuthentication").and_then(Value::as_bool) else {
        return bad("Say whether passwords are allowed.");
    };
    let root_login = match input.get("permitRootLogin").and_then(Value::as_str) {
        Some("yes") => "yes",
        Some("no") => "no",
        Some("prohibit-password") => "prohibit-password",
        _ => return bad("Root login must be yes, prohibit-password or no."),
    };
    let tries = integer(input, "maxAuthTries", 1..=10)?;
    let ssh = read_ssh(m).await?;
    may_apply(
        &m.username,
        password,
        root_login,
        ssh.pubkey,
        ssh.keys.len(),
    )?;

    let yes_no = if password { "yes" } else { "no" };
    let dropin = STANDARD.encode(format!(
        "# Managed by OpenDeploy\nPasswordAuthentication {yes_no}\nKbdInteractiveAuthentication {yes_no}\nPermitRootLogin {root_login}\nMaxAuthTries {tries}\n"
    ));
    let expected_root = if root_login == "prohibit-password" {
        "prohibit-password|without-password"
    } else {
        root_login
    };
    let token = random(16).replace(|c: char| !c.is_ascii_alphanumeric(), "x");
    let confirm = format!("/run/opendeploy-ssh-confirm-{token}");
    let script_path = format!("/run/opendeploy-ssh-revert-{token}.sh");
    let restore = format!(
        "if [ -f {DROPIN_BACKUP} ]; then mv {DROPIN_BACKUP} {DROPIN}; else rm -f {DROPIN}; fi; \
         if [ -f {MAIN_BACKUP} ]; then mv {MAIN_BACKUP} /etc/ssh/sshd_config; fi"
    );
    let reload = "systemctl reload ssh 2>/dev/null || systemctl reload sshd";
    // There is no connection to lose on this machine, so nothing has to confirm the change.
    let schedule = if m.target.is_local() {
        String::new()
    } else {
        let revert = STANDARD.encode(format!(
            "sleep {REVERT_AFTER}\nif [ -f {confirm} ]; then rm -f {confirm} {script_path}; exit 0; fi\n\
             if [ \"$(cat {PENDING} 2>/dev/null)\" = \"{token}\" ]; then\n{restore}\n{reload}\nrm -f {PENDING}\nfi\nrm -f {script_path}\n"
        ));
        format!(
            r#"echo '{revert}' | base64 -d | $SUDO tee {script_path} >/dev/null
$SUDO nohup sh {script_path} </dev/null >/dev/null 2>&1 &
kill -0 $! 2>/dev/null || fail "Could not schedule the automatic rollback, changes were reverted""#
        )
    };
    run(
        &m.target,
        &format!(
            r#"set -e
SSHD=$(command -v sshd || echo /usr/sbin/sshd)
if [ -n "$($SUDO find {PENDING} -mmin -3 2>/dev/null)" ]; then
  echo "Another SSH change is still waiting for confirmation, try again in a minute" >&2; exit 1
fi
echo {token} | $SUDO tee {PENDING} >/dev/null
fail() {{
  $SUDO sh -c '{restore}'
  $SUDO rm -f {PENDING}
  echo "$1" >&2
  exit 1
}}
$SUDO mkdir -p /etc/ssh/sshd_config.d
$SUDO rm -f {MAIN_BACKUP}
FIRST=$($SUDO grep -vE '^[[:space:]]*(#|$)' /etc/ssh/sshd_config | head -n 1)
if [ -f {DROPIN} ]; then $SUDO cp {DROPIN} {DROPIN_BACKUP}; else $SUDO rm -f {DROPIN_BACKUP}; fi
# sshd keeps the first value it reads, so the drop-in has to be included before anything else
if ! printf '%s\n' "$FIRST" | grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf'; then
  $SUDO cp /etc/ssh/sshd_config {MAIN_BACKUP}
  $SUDO sed -i '1i Include /etc/ssh/sshd_config.d/*.conf' /etc/ssh/sshd_config
fi
echo '{dropin}' | base64 -d | $SUDO tee {DROPIN} >/dev/null
$SUDO "$SSHD" -t || fail "Invalid SSH configuration, changes were reverted"
EFFECTIVE=$($SUDO "$SSHD" -T 2>/dev/null)
printf '%s\n' "$EFFECTIVE" | grep -qx "passwordauthentication {yes_no}" \
  && printf '%s\n' "$EFFECTIVE" | grep -qxE "permitrootlogin ({expected_root})" \
  && printf '%s\n' "$EFFECTIVE" | grep -qx "maxauthtries {tries}" \
  || fail "Another SSH configuration file overrides these settings, changes were reverted"
{schedule}
$SUDO {reload_first} 2>/dev/null || $SUDO systemctl reload sshd || fail "The SSH server could not be reloaded, changes were reverted""#,
            reload_first = "systemctl reload ssh",
        ),
        QUICK,
    )
    .await?;
    let cleanup = format!("$SUDO rm -f {MAIN_BACKUP} {DROPIN_BACKUP} {PENDING}");
    if m.target.is_local() {
        run(&m.target, &cleanup, QUICK).await?;
        return Ok(());
    }
    // Only a new connection shows that the settings still let OpenDeploy in.
    for _ in 0..5 {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if run(
            &m.target,
            &format!("set -e\n$SUDO touch {confirm}\n{cleanup}"),
            QUICK,
        )
        .await
        .is_ok()
        {
            return Ok(());
        }
    }
    bad(format!(
        "OpenDeploy could not reconnect after applying the SSH settings. They will be reverted automatically within {REVERT_AFTER} seconds"
    ))
}

async fn remove_key(m: &Machine, print: &str) -> AppResult<()> {
    let print = fingerprint(print)?;
    if m.own.iter().any(|o| o == print) {
        return bad(
            "This is the key OpenDeploy uses to connect to the server and can't be removed",
        );
    }
    let ssh = read_ssh(m).await?;
    if !ssh.password && ssh.keys.iter().all(|k| k["fingerprint"] == print) {
        return bad(
            "This is the last key and password sign-in is off, so nobody could sign in any more.",
        );
    }
    run(
        &m.target,
        &format!(
            r#"set -e
f="$HOME/.ssh/authorized_keys"
target={}
# Two removals at once would both rewrite the original file and one key would come back
if command -v flock >/dev/null 2>&1; then
  exec 9>"$f.opendeploy.lock"
  flock -w 30 9 || {{ echo "Another key removal is in progress, try again" >&2; exit 1; }}
fi
tmp=$(mktemp)
removed=0
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in ''|'#'*) printf '%s\n' "$line" >> "$tmp"; continue ;; esac
  fp=$(printf '%s\n' "$line" | ssh-keygen -lf /dev/stdin 2>/dev/null | awk '{{print $2}}')
  if [ "$fp" = "$target" ]; then removed=$((removed+1)); continue; fi
  printf '%s\n' "$line" >> "$tmp"
done < "$f"
if [ "$removed" -eq 0 ]; then rm -f "$tmp"; echo "Key not found" >&2; exit 1; fi
cp "$f" "$f.opendeploy.bak"
# Writing through the existing file keeps its owner and permissions
cat "$tmp" > "$f"
rm -f "$tmp""#,
            quote(print)
        ),
        QUICK,
    )
    .await?;
    Ok(())
}

async fn activity(m: &Machine) -> AppResult<Value> {
    let output = run(
        &m.target,
        r#"echo "<<sessions"
who 2>/dev/null || true
echo "<<logins"
last -i -w -n 20 2>/dev/null | grep -vE '^(reboot|wtmp|$)' || true
echo "<<failed"
LOGS=""
SOURCE=none
if command -v journalctl >/dev/null 2>&1 && [ -n "$($SUDO journalctl _COMM=sshd _COMM=sshd-session -n 1 -q --no-pager 2>/dev/null)" ]; then
  SOURCE=journal
  LOGS=$($SUDO journalctl _COMM=sshd _COMM=sshd-session --since "24 hours ago" --no-pager -o cat 2>/dev/null || true)
elif [ -f /var/log/auth.log ]; then
  SOURCE=file
  LOGS=$($SUDO tail -n 50000 /var/log/auth.log)
elif [ -f /var/log/secure ]; then
  SOURCE=file
  LOGS=$($SUDO tail -n 50000 /var/log/secure)
fi
# The user name is attacker text, so the address is taken from the end of the line
COUNTS=$(printf '%s\n' "$LOGS" | grep -E "Failed password|Invalid user|Connection closed by invalid user|authentication failure" \
  | sed -nE 's/.*from ([0-9a-fA-F:.]+)( port [0-9]+.*)?$/\1/p;t;s/.*rhost=([0-9a-fA-F:.]+).*/\1/p' | sort | uniq -c | sort -rn || true)
printf '%s\n' "$COUNTS" | head -5000
echo "<<failedSummary"
printf '%s\n' "$COUNTS" | awk 'NF { total += $1; ips++ } END { print total + 0, ips + 0 }'
echo "<<failedSource"
echo "$SOURCE""#,
        QUICK,
    )
    .await?;
    let parts = sections(&output);
    let lines = |key: &str| parts.get(key).into_iter().flatten();
    let sessions: Vec<Value> = lines("sessions")
        .map(|line| {
            let columns: Vec<&str> = line.split_whitespace().collect();
            let from = line
                .split_once('(')
                .and_then(|(_, rest)| rest.split_once(')'))
                .map(|(from, _)| from);
            let since: Vec<&str> = columns
                .iter()
                .skip(2)
                .take_while(|c| !c.starts_with('('))
                .copied()
                .collect();
            json!({"user": columns.first(), "terminal": columns.get(1), "since": since.join(" "), "from": from})
        })
        .collect();
    let logins: Vec<Value> = lines("logins")
        .map(|line| {
            let columns: Vec<&str> = line.split_whitespace().collect();
            let at = |i: usize| columns.get(i).copied().unwrap_or("");
            json!({"user": at(0), "terminal": at(1), "from": at(2),
                   "when": columns.iter().skip(3).copied().collect::<Vec<_>>().join(" ")})
        })
        .collect();
    let failed: Vec<Value> = lines("failed")
        .filter_map(|line| {
            let (count, address) = line.trim().split_once(' ')?;
            address.trim().parse::<IpAddr>().ok()?;
            Some(json!({"ip": address.trim(), "attempts": count.parse::<u64>().ok()?}))
        })
        .collect();
    let summary = lines("failedSummary").next().map_or("", String::as_str);
    let mut summary = summary
        .split_whitespace()
        .map(|n| n.parse::<u64>().unwrap_or(0));
    let file = lines("failedSource").next().is_some_and(|s| s == "file");
    Ok(json!({
        "activeSessions": sessions,
        "recentLogins": logins,
        "failedLogins": failed,
        "failedLoginsTotal": summary.next().unwrap_or(0),
        "failedLoginsUniqueIps": summary.next().unwrap_or(0),
        "failedLoginsWindow": if file { "logFile" } else { "24h" },
        "panelIps": panel_ips(m).await?,
    }))
}

fn allowed(actor: &Actor) -> AppResult<()> {
    if !actor.is_admin() {
        return Err(AppError::Forbidden("Only owners and admins can see this."));
    }
    Ok(())
}

fn field<'a>(input: &'a Map<String, Value>, name: &str) -> &'a str {
    input.get(name).and_then(Value::as_str).unwrap_or("")
}

pub async fn read(
    app: &App,
    actor: &Actor,
    action: &str,
    server: &str,
) -> AppResult<Option<Value>> {
    if !matches!(
        action,
        "fail2banStatus" | "exposedPorts" | "sshSecurity" | "pendingUpdates" | "activity"
    ) {
        return Ok(None);
    }
    allowed(actor)?;
    let m = machine(app, actor, server, false).await?;
    Ok(Some(match action {
        "fail2banStatus" => fail2ban_status(&m).await?,
        "exposedPorts" => exposed_ports(&m).await?,
        "sshSecurity" => ssh_security(&m).await?,
        "pendingUpdates" => pending_updates(&m).await?,
        _ => activity(&m).await?,
    }))
}

pub async fn write(
    app: &App,
    actor: &Actor,
    action: &str,
    input: &Map<String, Value>,
) -> AppResult<Value> {
    allowed(actor)?;
    let m = machine(app, actor, field(input, "serverId"), true).await?;
    match action {
        "configureFail2ban" => configure_fail2ban(&m, input).await?,
        "setFail2banEnabled" => {
            let Some(enabled) = input.get("enabled").and_then(Value::as_bool) else {
                return bad("Say whether fail2ban should run.");
            };
            let verb = if enabled { "enable" } else { "disable" };
            run(
                &m.target,
                &format!("$SUDO systemctl {verb} --now fail2ban"),
                QUICK,
            )
            .await?;
        }
        "banIp" => ban(&m, field(input, "ip")).await?,
        "unbanIp" => {
            let (jail, address) = (jail(field(input, "jail"))?, ip(field(input, "ip"))?);
            let script = format!(
                "$SUDO fail2ban-client set {} unbanip {} >/dev/null",
                quote(jail),
                quote(&address.to_string())
            );
            run(&m.target, &script, QUICK).await?;
        }
        "disconnectSession" => {
            let terminal = terminal(field(input, "terminal"))?;
            // Banned first, so that the person cannot come straight back.
            if !field(input, "banIp").is_empty() {
                ban(&m, field(input, "banIp")).await?;
            }
            let script = format!(
                "$SUDO pkill -KILL -t {} || {{ echo 'No active session found on {terminal}' >&2; exit 1; }}",
                quote(terminal)
            );
            run(&m.target, &script, QUICK).await?;
        }
        "updateSshSettings" => update_ssh(&m, input).await?,
        "removeAuthorizedKey" => remove_key(&m, field(input, "fingerprint")).await?,
        _ => return Err(AppError::NotFound),
    }
    Ok(true.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_but_addresses_and_names_reaches_the_shell() {
        assert_eq!(network("10.0.0.0/8").unwrap(), "10.0.0.0/8");
        assert_eq!(network("2001:db8::1").unwrap(), "2001:db8::1");
        for bad in [
            "1.2.3.4; reboot",
            "$(id)",
            "10.0.0.0/33",
            "10.0.0.0/+8",
            "1.2.3.4 5.6.7.8",
            "fe80::1%eth0",
            "",
        ] {
            assert!(network(bad).is_err(), "{bad}");
        }
        assert!(
            jail("sshd").is_ok()
                && jail("-x").is_err()
                && jail("a b").is_err()
                && jail("a;b").is_err()
        );
        assert!(terminal("pts/3").is_ok() && terminal("tty1").is_ok());
        for bad in ["pts/", "pts/1;id", "../1", "tty", "-t"] {
            assert!(terminal(bad).is_err(), "{bad}");
        }
        assert!(fingerprint(&format!("SHA256:{}", "a".repeat(43))).is_ok());
        assert!(fingerprint(&format!("SHA256:{}'", "a".repeat(42))).is_err());
    }

    #[test]
    fn nobody_is_locked_out_over_ssh() {
        assert!(may_apply("root", false, "prohibit-password", true, 1).is_ok());
        assert!(may_apply("root", true, "no", true, 1).is_err());
        assert!(may_apply("admin", true, "no", true, 0).is_ok());
        assert!(may_apply("admin", false, "no", true, 0).is_err());
        assert!(may_apply("admin", false, "yes", false, 2).is_err());
    }

    #[test]
    fn the_panel_is_never_banned() {
        let panel = vec!["10.1.2.3".to_string()];
        for bad in ["10.1.2.3", "::ffff:10.1.2.3", "127.0.0.1", "::1", "0.0.0.0"] {
            assert!(may_ban(bad.parse().unwrap(), &panel).is_err(), "{bad}");
        }
        assert!(may_ban("10.1.2.4".parse().unwrap(), &panel).is_ok());
    }

    #[test]
    fn outputs_of_the_server_are_read() {
        let ban = parse_ban(
            "sshd",
            "1.2.3.4 \t2026-01-01 10:00:00 + -1 = 9999-12-31 23:59:59",
        )
        .unwrap();
        assert_eq!(
            (ban["permanent"].as_bool(), ban["expiresAt"].is_null()),
            (Some(true), true)
        );
        let key = parse_key(
            "2|256 SHA256:abc my laptop (ED25519)",
            &["SHA256:abc".into()],
        )
        .unwrap();
        assert_eq!(
            (key["comment"].as_str(), key["usedByDokploy"].as_bool()),
            (Some("my laptop"), Some(true))
        );
        let sockets = vec![
            "tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:((\"sshd\",pid=1,fd=3))".to_string(),
            "tcp LISTEN 0 128 [::]:22 [::]:*".to_string(),
            "tcp LISTEN 0 128 127.0.0.1:5432 0.0.0.0:*".to_string(),
        ];
        let ports = parse_ports(&sockets, &HashMap::new());
        assert_eq!(ports.len(), 1);
        assert_eq!(ports[0]["addresses"], json!(["0.0.0.0", "::"]));
        let config: Vec<String> =
            jail_config(-1, 600, 5, &["127.0.0.1/8".into(), "9.9.9.9".into()])
                .lines()
                .map(Into::into)
                .collect();
        assert_eq!(
            parse_config(&config).unwrap()["ignoreip"],
            json!(["9.9.9.9"])
        );
    }
}
