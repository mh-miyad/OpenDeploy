//! Looking after the machine itself: updates, a restart, swap, memory and disk space, in words for
//! people who have never used a terminal.

use std::collections::HashMap;

use serde_json::{Value, json};

use crate::access::Actor;
use crate::api::Input;
use crate::error::{AppError, AppResult, bad};
use crate::exec::Target;
use crate::jobs::{self, Job};
use crate::{App, packages, servers, swarm};

/// Updating these restarts every container, so they have a step of their own.
const DOCKER: &str = "docker.io docker-ce docker-ce-cli docker-ce-rootless-extras docker-buildx-plugin docker-compose-plugin docker-model-plugin docker-buildx docker-compose-v2 containerd containerd.io runc";

const STATUS: &str = r#"
awk '/^MemTotal/{t=$2}/^MemAvailable/{a=$2}/^MemFree/{f=$2}/^SwapTotal/{s=$2}/^SwapFree/{u=$2}
  END{c=a>f?a-f:0;printf "memoryTotal=%.0f\nmemoryUsed=%.0f\nmemoryCopies=%.0f\nswapTotal=%.0f\nswapUsed=%.0f\n",t*1024,(t-a)*1024,c*1024,s*1024,(s-u)*1024}' /proc/meminfo
df -kP / | awk 'NR==2{printf "diskUsed=%.0f\ndiskTotal=%.0f\ndiskFree=%.0f\n",$3*1024,($3+$4)*1024,$4*1024}'
awk '$1=="/swapfile"{printf "swapFile=%.0f\n",$3*1024}' /proc/swaps
awk '/^btime/{print "startedAt=" $2}' /proc/stat
echo "boot=$(cat /proc/sys/kernel/random/boot_id)"
if [ -e /var/run/reboot-required ]; then echo restartNeeded=yes
elif command -v needs-restarting >/dev/null; then needs-restarting -r >/dev/null 2>&1; [ $? != 1 ] || echo restartNeeded=yes; fi
echo "checkedAt=$(stat -c %Y /var/lib/apt/periodic/update-success-stamp /var/lib/apt/lists/partial 2>/dev/null | sort -n | tail -n 1)"
if command -v apt-get >/dev/null; then
  echo manager=apt
  apt-get -s --with-new-pkgs upgrade 2>/dev/null | awk '/^Inst /{print "package=" $2 ($0 ~ /-[Ss]ecurity/ ? " security" : "")}'
elif command -v dnf >/dev/null; then echo manager=dnf; dnf -q check-update 2>/dev/null | awk 'NF==3{print "package=" $1}'
elif command -v yum >/dev/null; then echo manager=yum; yum -q check-update 2>/dev/null | awk 'NF==3{print "package=" $1}'
elif command -v apk >/dev/null; then echo manager=apk; apk version -l '<' 2>/dev/null | awk 'NR>1{print "package=" $1}'
fi
du -sk /var/cache/apt/archives 2>/dev/null | awk '{printf "packageFiles=%.0f\n",$1*1024}'
du -sk /var/log/journal 2>/dev/null | awk '{printf "logs=%.0f\n",$1*1024}'
if command -v docker >/dev/null; then timeout 10 docker system df --format 'docker={{.Type}}|{{.Reclaimable}}' 2>/dev/null; fi
true
"#;

const KEEP_LOGS: u64 = 200 * 1024 * 1024;

/// Ends after a failed source or a half-finished earlier update, both of which people without a
/// terminal cannot repair.
const UPDATE: &str = r#"
case $PM in
apt)
  [ -z "$(dpkg --audit 2>/dev/null)" ] || dpkg --force-confdef --force-confold --configure -a
  echo 'Looking for updates.'
  apt-get -qq -o DPkg::Lock::Timeout=300 update || echo 'Some package sources did not answer. Updates from the others are installed.'
  held=$(installed)
  if [ -n "$held" ]; then
    trap 'apt-mark unhold $held >/dev/null' EXIT
    trap 'exit 1' HUP INT TERM
    apt-mark hold $held >/dev/null
  fi
  new=$(apt-get -s --with-new-pkgs upgrade | awk '/^Inst /{print $2}')
  [ -n "$new" ] || { echo 'Everything is up to date.'; exit 0; }
  $APT --with-new-pkgs upgrade || exit 1
  # Debian only asks for a restart when a certain package is there.
  if printf '%s\n' "$new" | grep -qE '^(linux-image|libc6$|libssl|systemd$|dbus$)' && [ ! -e /var/run/reboot-required ]; then
    echo '*** System restart required ***' > /var/run/reboot-required
  fi ;;
dnf|yum) $PM -y --exclude='docker*' --exclude='containerd*' upgrade || exit 1 ;;
apk) apk upgrade --update-cache || exit 1 ;;
esac
echo 'The updates are installed.'
"#;

const UPDATE_DOCKER: &str = r#"
running() { docker service ls --format '{{.Replicas}}' 2>/dev/null | awk '{split($1,n,"/");if(n[1]+0<n[2]+0)m++}END{print m+0}'; }
waiting=$(running)
case $PM in
apt) apt-get -qq -o DPkg::Lock::Timeout=300 update; $APT --only-upgrade install $(installed) || exit 1 ;;
dnf|yum) $PM -y upgrade 'docker*' 'containerd*' || exit 1 ;;
apk) apk upgrade --update-cache docker containerd || exit 1 ;;
esac
echo 'Docker is up to date. Waiting for your services to come back.'
n=0
until docker info >/dev/null 2>&1 && [ "$(running)" -le "$waiting" ]; do
  n=$((n+1)); [ $n -lt 60 ] || { echo 'Some services are not back yet. Look at them on the Services page.' >&2; exit 1; }
  sleep 3
done
echo 'Everything runs again.'
"#;

/// Only what comes back by itself when it is needed again, so nobody can lose anything.
const CLEAN: &str = r#"
free() { df -kP / | awk 'NR==2{print $4}'; }
before=$(free)
echo 'Files of installed updates'
if command -v apt-get >/dev/null; then apt-get clean
elif command -v dnf >/dev/null; then dnf -q clean packages
elif command -v yum >/dev/null; then yum -q clean packages
elif command -v apk >/dev/null; then rm -f /var/cache/apk/*.apk; fi
if command -v journalctl >/dev/null; then echo 'Old system logs'; journalctl -q --vacuum-size=200M; fi
if command -v docker >/dev/null; then
  echo 'Leftovers of earlier deployments'; docker image prune -f | tail -n 1
  echo 'Build cache'; docker builder prune -af | tail -n 1
fi
awk -v a="$before" -v b="$(free)" 'BEGIN{f=(b-a)/1024;if(f<0)f=0;if(f>1024)printf "%.1f GB is free again.\n",f/1024;else printf "%.0f MB is free again.\n",f}'
"#;

const FREE_MEMORY: &str = r#"
free() { awk '/^MemFree/{print $2}' /proc/meminfo; }
before=$(free)
sync
if ! (echo 3 > /proc/sys/vm/drop_caches) 2>/dev/null; then echo 'This server does not allow that. The provider manages its memory.' >&2; exit 1; fi
awk -v a="$before" -v b="$(free)" 'BEGIN{f=(b-a)/1024;printf "%.0f MB of memory is free again.\n",f<0?0:f}'
"#;

const RESTART_NEEDED: &str = r#"[ -e /var/run/reboot-required ] || { command -v needs-restarting >/dev/null && { needs-restarting -r >/dev/null 2>&1; [ $? = 1 ]; }; }"#;

/// Delayed and detached, so the result is saved before the machine goes down.
const RESTART: &str = r#"
command -v shutdown >/dev/null || { echo 'A restart is not possible from here. Use the page of your provider.' >&2; exit 1; }
if command -v systemctl >/dev/null && systemctl cat docker.service >/dev/null 2>&1; then systemctl -q enable docker; fi
nohup sh -c 'sleep 4; shutdown -r now' >/dev/null 2>&1 &
echo 'The server restarts now. It is back in one or two minutes.'
"#;

const SWAP: &str = r#"
stop() { echo "$1" >&2; exit 1; }
old=$(awk '$1=="/swapfile"{print $3}' /proc/swaps)
if [ -n "$old" ]; then
  used=$(awk '$1=="/swapfile"{print $4}' /proc/swaps)
  free=$(awk '/^MemAvailable/{print $2}' /proc/meminfo)
  [ $((used + 200000)) -lt "$free" ] || stop 'The extra memory is in use right now and does not fit into the real memory. Restart the server or stop a service first.'
elif [ -e /swapfile ] && [ "$(dd if=/swapfile bs=1 skip=4086 count=10 2>/dev/null)" != SWAPSPACE2 ]; then
  stop 'There is a file /swapfile on this server that is something else, so nothing was changed.'
fi
if [ "$size" != 0 ]; then
  kept=$(du -k /swapfile 2>/dev/null | cut -f1)
  room=$(( $(df -kP / | awk 'NR==2{print $4}') + ${kept:-0} ))
  [ $((size * 1048576 + 2097152)) -lt "$room" ] || stop "There is not enough free disk space for $size GB."
fi
[ -z "$old" ] || swapoff /swapfile || exit 1
rm -f /swapfile
sed -i '\#^/swapfile[[:space:]]#d' /etc/fstab
[ "$size" != 0 ] || { echo 'The extra memory is removed.'; exit 0; }
umask 077
use() { mkswap /swapfile >/dev/null && swapon /swapfile 2>/dev/null; }
touch /swapfile
# Btrfs accepts no other file for this.
chattr +C /swapfile 2>/dev/null
# Some file systems refuse a file that was reserved and not written.
if ! { fallocate -l "${size}G" /swapfile 2>/dev/null && use; }; then
  rm -f /swapfile; touch /swapfile; chattr +C /swapfile 2>/dev/null
  if ! { dd if=/dev/zero of=/swapfile bs=1M count=$((size * 1024)) 2>/dev/null && use; }; then
    rm -f /swapfile
    stop 'This server does not allow extra memory on its disk. That is common for very cheap virtual servers.'
  fi
fi
echo '/swapfile none swap sw 0 0' >> /etc/fstab
if [ ! -e /etc/sysctl.d/99-opendeploy.conf ]; then
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-opendeploy.conf
  sysctl -q -p /etc/sysctl.d/99-opendeploy.conf || true
fi
echo "The server has $size GB of extra memory now."
"#;

fn with_packages(script: &str) -> String {
    format!(
        "{}installed() {{ dpkg-query -W -f '${{db:Status-Abbrev}} ${{Package}}\\n' {DOCKER} 2>/dev/null | awk '$1==\"ii\"{{printf \"%s \",$2}}'; }}\n{script}",
        packages::DETECT
    )
}

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Update,
    UpdateDocker,
    Clean,
    FreeMemory,
    Swap(u64),
    Restart,
    RestartIfNeeded,
}

impl Step {
    fn title(self) -> &'static str {
        match self {
            Self::Update => "Install updates",
            Self::UpdateDocker => "Update Docker",
            Self::Clean => "Clean up the disk",
            Self::FreeMemory => "Free memory",
            Self::Swap(0) => "Remove the extra memory",
            Self::Swap(_) => "Add extra memory",
            Self::Restart | Self::RestartIfNeeded => "Restart",
        }
    }

    fn script(self) -> String {
        match self {
            Self::Update => with_packages(UPDATE),
            Self::UpdateDocker => with_packages(UPDATE_DOCKER),
            Self::Clean => CLEAN.into(),
            Self::FreeMemory => FREE_MEMORY.into(),
            Self::Swap(size) => format!("size={size}\n{SWAP}"),
            Self::Restart => RESTART.into(),
            Self::RestartIfNeeded => format!(
                "if ! {{ {RESTART_NEEDED}; }}; then echo 'No restart is needed.'; exit 0; fi\n{RESTART}"
            ),
        }
    }
}

/// How much extra memory suits a server, in GB. None for one that has enough.
fn advised_swap(memory: u64, swap: u64, disk_free: u64) -> Option<u64> {
    const GB: u64 = 1024 * 1024 * 1024;
    if swap >= GB || memory > 12 * GB {
        return None;
    }
    let wanted = if memory < 5 * GB / 2 { 2 } else { 4 };
    [wanted, 2, 1]
        .into_iter()
        .find(|size| disk_free > (size + 4) * GB)
}

/// "1.5GB (80%)" in bytes.
fn docker_size(text: &str) -> u64 {
    let text = text.split_whitespace().next().unwrap_or("");
    let unit = text.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.');
    let factor = match unit {
        "kB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        "TB" => 1e12,
        _ => 1.0,
    };
    let number = text[..text.len() - unit.len()].parse::<f64>();
    (number.unwrap_or(0.0) * factor) as u64
}

fn parse(text: &str) -> Value {
    let mut facts = HashMap::new();
    let mut packages = Vec::new();
    let mut cleanable = 0;
    for (key, value) in text.lines().filter_map(|l| l.split_once('=')) {
        match key {
            "package" => packages.push(value),
            "docker" => {
                if let Some(size) = value.strip_prefix("Build Cache|") {
                    cleanable += docker_size(size);
                }
            }
            _ => {
                facts.insert(key, value);
            }
        }
    }
    let number = |key| facts.get(key).and_then(|v| v.parse::<u64>().ok());
    let amount = |key| number(key).unwrap_or(0);
    cleanable += amount("packageFiles") + amount("logs").saturating_sub(KEEP_LOGS);

    let is_docker = |name: &str| {
        DOCKER
            .split(' ')
            .any(|d| name == d || name.strip_prefix(d).is_some_and(|r| r.starts_with('.')))
    };
    let (docker, others): (Vec<&str>, Vec<&str>) = packages
        .iter()
        .partition(|p| is_docker(p.split(' ').next().unwrap_or("")));
    let security = others.iter().filter(|p| p.ends_with(" security")).count();
    let names: Vec<&str> = others.iter().filter_map(|p| p.split(' ').next()).collect();
    json!({
        "updates": {
            "supported": facts.contains_key("manager"),
            "count": names.len(),
            "security": security,
            "names": names,
            "docker": !docker.is_empty(),
            "checkedAt": number("checkedAt").map(|t| t * 1000),
        },
        "restartNeeded": facts.contains_key("restartNeeded"),
        "startedAt": number("startedAt").map(|t| t * 1000),
        "boot": facts.get("boot"),
        "memory": {"total": amount("memoryTotal"), "used": amount("memoryUsed"), "copies": amount("memoryCopies")},
        "swap": {
            "total": amount("swapTotal"),
            "used": amount("swapUsed"),
            "own": amount("swapFile"),
            "advised": advised_swap(amount("memoryTotal"), amount("swapTotal"), amount("diskFree")),
        },
        "disk": {"total": amount("diskTotal"), "used": amount("diskUsed"), "cleanable": cleanable},
    })
}

fn allow(actor: &Actor) -> AppResult<()> {
    if actor.is_admin() {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Only administrators can look after the server itself.",
    ))
}

pub async fn status(app: &App, actor: &Actor, server: &str) -> AppResult<Value> {
    allow(actor)?;
    let (view, target) = servers::reach(app, actor, server).await?;
    let mut status = parse(&target.root(STATUS).await?.ok()?);
    status["changeable"] = view.changeable().is_ok().into();
    Ok(status)
}

async fn steps(target: &Target, action: &str, input: &Input) -> AppResult<Vec<Step>> {
    Ok(match action {
        "update" => vec![Step::Update],
        "updateDocker" => vec![Step::UpdateDocker],
        "clean" => vec![Step::Clean],
        "freeMemory" => vec![Step::FreeMemory],
        "swap" => match input.number("size", -1)? {
            size @ 0..=16 => vec![Step::Swap(size as u64)],
            _ => return bad("Choose between 0 and 16 GB."),
        },
        "restart" => vec![Step::Restart],
        "everything" => {
            let status = parse(&target.root(STATUS).await?.ok()?);
            let mut steps = vec![Step::Update, Step::Clean];
            if let Some(size) = status["swap"]["advised"].as_u64() {
                steps.push(Step::Swap(size));
            }
            steps.push(Step::FreeMemory);
            if input.flag("restart") {
                steps.push(Step::RestartIfNeeded);
            }
            steps
        }
        _ => return Err(AppError::NotFound),
    })
}

async fn work(target: &Target, steps: &[Step], job: &Job) -> AppResult<()> {
    let mut failed = Vec::new();
    for (at, step) in steps.iter().enumerate() {
        if steps.len() > 1 {
            let gap = if at == 0 { "" } else { "\n" };
            job.line(&format!(
                "{gap}Step {} of {}: {}",
                at + 1,
                steps.len(),
                step.title()
            ));
        }
        // After a failed update, a restart could end in a machine that does not start.
        if *step == Step::RestartIfNeeded && failed.contains(&Step::Update.title()) {
            job.line("The updates did not succeed, so the server is not restarted.");
            continue;
        }
        match target.root_job(&step.script(), None, job).await {
            Ok(()) => {}
            Err(AppError::Remote(reason)) if steps.len() > 1 => {
                job.line(&reason);
                failed.push(step.title());
            }
            Err(e) => return Err(e),
        }
    }
    if failed.is_empty() {
        return Ok(());
    }
    bad(format!(
        "This did not succeed: {}. Everything else is done.",
        failed.join(", ")
    ))
}

pub async fn write(app: &App, actor: &Actor, action: &str, input: &Input) -> AppResult<Value> {
    allow(actor)?;
    let id = input.server();
    let (view, target) = servers::open(app, actor, &id).await?;
    let steps = steps(&target, action, input).await?;
    let interrupts = steps.iter().any(|s| {
        matches!(
            s,
            Step::Restart | Step::RestartIfNeeded | Step::UpdateDocker
        )
    });
    if interrupts && id == "local" && !app.busy.lock().unwrap().is_empty() {
        return bad(
            "Something is being deployed or backed up right now. Try again when it has finished.",
        );
    }
    let lock = swarm::lock(app, &format!("care:{id}"))?;
    if steps == [Step::Restart] {
        target.root(RESTART).await?.ok()?;
        return Ok(json!({"success": true}));
    }
    let what = match action {
        "everything" => "Look after the server",
        _ => steps[0].title(),
    };
    let url = jobs::spawn(
        app,
        actor,
        format!("{}: {what}", view.name),
        move |job| async move {
            let _lock = lock;
            work(&target, &steps, &job).await
        },
    )
    .await?;
    Ok(json!({"jobId": url.strip_prefix("/jobs/")}))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Step; 8] = [
        Step::Update,
        Step::UpdateDocker,
        Step::Clean,
        Step::FreeMemory,
        Step::Swap(0),
        Step::Swap(2),
        Step::Restart,
        Step::RestartIfNeeded,
    ];

    #[test]
    fn scripts_are_valid_shell() {
        for script in ALL.iter().map(|s| s.script()).chain([STATUS.into()]) {
            let out = std::process::Command::new("sh")
                .args(["-n", "-c", &script])
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{script}\n{}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[test]
    fn the_answer_of_a_server_is_read() {
        let status = parse(
            "memoryTotal=2054000000\nmemoryUsed=900000000\nmemoryCopies=700000000\nswapTotal=0\nswapUsed=0\n\
             diskUsed=9000000000\ndiskTotal=40000000000\ndiskFree=31000000000\nstartedAt=1798800000\nboot=abc\n\
             restartNeeded=yes\ncheckedAt=1798900000\nmanager=apt\npackage=libssl3 security\npackage=curl\n\
             package=docker-ce\npackage=containerd.io security\npackageFiles=1000\nlogs=209716200\n\
             docker=Images|4.1GB (80%)\ndocker=Build Cache|1.5GB\n",
        );
        assert_eq!(status["updates"]["count"], 2);
        assert_eq!(status["updates"]["security"], 1);
        assert_eq!(status["updates"]["names"], json!(["libssl3", "curl"]));
        assert_eq!(status["updates"]["docker"], true);
        assert_eq!(status["restartNeeded"], true);
        assert_eq!(status["boot"], "abc");
        assert_eq!(status["swap"]["advised"], 2);
        let cleanable = status["disk"]["cleanable"].as_u64().unwrap();
        assert!(
            (1_500_000_000..1_500_003_000).contains(&cleanable),
            "{cleanable}"
        );

        let bare =
            parse("manager=dnf\npackage=docker-ce.x86_64\npackage=kernel.x86_64\ncheckedAt=\n");
        assert_eq!(bare["updates"]["names"], json!(["kernel.x86_64"]));
        assert_eq!(bare["updates"]["checkedAt"], Value::Null);
        assert_eq!(bare["restartNeeded"], false);
        assert_eq!(parse("")["updates"]["supported"], false);
    }

    #[test]
    fn extra_memory_is_advised_only_where_it_helps() {
        const GB: u64 = 1024 * 1024 * 1024;
        assert_eq!(advised_swap(GB, 0, 30 * GB), Some(2));
        assert_eq!(advised_swap(4 * GB, 0, 30 * GB), Some(4));
        assert_eq!(advised_swap(4 * GB, 0, 7 * GB), Some(2));
        assert_eq!(advised_swap(4 * GB, 0, 3 * GB), None);
        assert_eq!(advised_swap(4 * GB, 2 * GB, 30 * GB), None);
        assert_eq!(advised_swap(64 * GB, 0, 30 * GB), None);
    }
}
