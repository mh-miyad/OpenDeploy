#!/usr/bin/env bash
# Installs OpenDeploy on a Linux computer or server with systemd, or updates it. Run it as root.
#
#   OPENDEPLOY_REF            branch, tag or commit to build from source instead of using a release
#   OPENDEPLOY_REPOSITORY     owner/name on GitHub
#   OPENDEPLOY_BINARY         path of a finished program to install
#   OPENDEPLOY_LEAVE_MACHINE  set it to 1 to keep the firewall, swap and updates of this machine as they are
#   OPENDEPLOY_HOST           address the web interface listens on: 0.0.0.0 on a server, 127.0.0.1 on a computer with a desktop
#   PORT                      port of the web interface; if not set, 3000 or the next one that is free
set -euo pipefail

repository=${OPENDEPLOY_REPOSITORY:-mh-miyad/OpenDeploy}
ref=${OPENDEPLOY_REF:-}
program=/usr/local/bin/opendeploy
settings=/etc/opendeploy.env
unit=/etc/systemd/system/opendeploy.service
# The names from before this program was called OpenDeploy.
old=dokploy-rs

listen=${OPENDEPLOY_HOST:-}
[[ -z $listen || $listen =~ ^[0-9.]+$ ]] || { echo "OPENDEPLOY_HOST must be an IPv4 address." >&2; exit 1; }

# Colors and live steps are for a person who watches. Anywhere else the whole output goes by as it is.
live='' bold='' dim='' green='' red='' blue='' plain=''
if [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && [ -z "${NO_COLOR:-}" ]; then
  live=yes bold=$'\e[1m' dim=$'\e[2m' green=$'\e[1;32m' red=$'\e[1;31m' blue=$'\e[1;38;5;75m' plain=$'\e[0m'
fi
rainbow=(205 177 141 111 75 80 115 185 221 215)
good='✓' bad='✗' frames=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
logo=('╔═╗┌─┐┌─┐┌┐┌╔╦╗┌─┐┌─┐┬  ┌─┐┬ ┬' '║ ║├─┘├┤ │││ ║║├┤ ├─┘│  │ │└┬┘' '╚═╝┴  └─┘┘└┘═╩╝└─┘┴  ┴─┘└─┘ ┴ ')
# Without UTF-8 this is three characters, and the signs above would arrive broken.
if [ "${#good}" != 1 ]; then good='+' bad='x' frames=('|' '/' '-' "\\") logo=(); fi
log=/var/log/opendeploy-install.log
work='' doing='' shown='' spinner=''
exec 3>&1 4>&2

paint() {
  local i
  for ((i = 0; i < ${#1}; i++)); do
    printf '\e[1;38;5;%sm%s' "${rainbow[i * ${#rainbow[@]} / ${#1}]}" "${1:i:1}"
  done
  printf '\e[0m\n'
}
spin() {
  local i=0 file total part
  while [ -e "$work/spinning" ]; do
    part=
    if [ -e "$work/progress" ]; then
      read -r file total <"$work/progress" || true
      part="$(($(stat -c %s "$file" 2>/dev/null || echo 0) * 100 / total))%"
    fi
    printf '\r\e[K  \e[1;38;5;%sm%s\e[0m %s  %s' "${rainbow[i % ${#rainbow[@]}]}" "${frames[i % ${#frames[@]}]}" "$1" "$dim$part$plain" >&3
    i=$((i + 1))
    sleep 0.1
  done 2>/dev/null
}
still() {
  if [ -n "$spinner" ]; then
    rm -f "$work/spinning" "$work/progress"
    wait "$spinner" 2>/dev/null || true
    spinner=''
    printf '\r\e[K' >&3
  fi
}
# step <while it runs> <when it is done> <command...>
step() {
  local began
  doing=$1
  if [ -z "$live" ]; then
    printf '\n==> %s\n' "$1"
    "${@:3}"
  else
    began=$(date +%s%N)
    printf '\n==> %s\n' "$1" >>"$log"
    : >"$work/spinning"
    spin "$1" &
    spinner=$!
    "${@:3}" >>"$log" 2>&1
    still
    began=$((($(date +%s%N) - began) / 100000000))
    printf '  %s %-60s %s\n' "$green$good$plain" "$2" "$dim$((began / 10)).$((began % 10)) s$plain"
  fi
  doing=''
}
# The steps hide their output, so the end of it has to come back when one of them stops.
explain() {
  if [ -n "$live" ] && [ -n "$doing" ] && [ -z "$shown" ]; then
    still
    printf '  %s %s\n' "$red$bad$plain" "$doing" >&4
    awk '/^==> / { n = 0; next } NF { line[n++] = $0 }
      END { if (n) print ""; for (i = n > 8 ? n - 8 : 0; i < n; i++) print "    " line[i] }' "$log" >&4
    printf '\n  Everything it said is in %s\n' "$log" >&4
    shown=yes
  fi
}
fail() { explain; printf '\n%sError:%s %s\n' "$red" "$plain" "$*" >&4; exit 1; }
finish() {
  if [ "$?" != 0 ]; then explain; fi
  still
  if [ -n "$live" ]; then printf '\e[?25h' >&3; fi
  if [ -n "$work" ]; then
    swapoff "$work/swap" 2>/dev/null || true
    rm -rf "$work" "$program.new"
  fi
}
secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

[ "$(id -u)" = 0 ] || fail "Run this as root, for example with sudo."
wsl=
if grep -qi microsoft /proc/version; then wsl=yes; fi
if [ ! -d /run/systemd/system ]; then
  [ -z "$wsl" ] || fail "Turn on systemd first. Run this here:
  printf '[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf
Then run  wsl --shutdown  in PowerShell, open this window again and repeat the install."
  fail "This needs Linux with systemd. On other systems use compose.yaml of $repository."
fi
if [ -n "$live" ]; then
  began=$(date +%s)
  trap finish EXIT
  (umask 077; date >"$log")
  printf '\e[?25l\n'
  for line in "${logo[@]}"; do printf '  '; paint "$line"; done
  printf '\n  %sWelcome to OpenDeploy%s\n  %sYour own cloud, on your own server.%s\n\n' "$bold" "$plain" "$dim" "$plain"
fi
neighbor=
if command -v docker >/dev/null && docker service inspect dokploy >/dev/null 2>&1; then neighbor=yes; fi
taken() {
  if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then return 0; fi
  command -v ss >/dev/null && [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]
}
if [ -f "$settings" ]; then
  port=$(sed -n 's/^PORT=//p' "$settings")
elif [ -f "/etc/$old.env" ]; then
  port=$(sed -n 's/^PORT=//p' "/etc/$old.env")
else
  port=${PORT:-3000}
  [[ $port =~ ^[0-9]+$ ]] || fail "PORT must be a number."
  if [ -n "${PORT:-}" ]; then
    if taken "$port"; then fail "Something already uses port $port. Choose another one with PORT."; fi
  else
    # Dokploy needs its port again later, even if it is turned off right now.
    if [ -n "$neighbor" ]; then port=3001; fi
    while taken "$port"; do port=$((port + 1)); done
    [ "$port" = 3000 ] || printf '  Port 3000 is in use, so OpenDeploy takes port %s.\n\n' "$port"
  fi
fi

work=$(mktemp -d /var/tmp/opendeploy-install-XXXXXX)
trap finish EXIT

packages() {
  if command -v apt-get >/dev/null; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null
  elif command -v dnf >/dev/null; then dnf install -y -q "$@"
  else fail "Install these packages first: $*"; fi
}
command -v curl >/dev/null || step "Installing curl" "curl is installed" packages curl ca-certificates

# The newest release that is not a preview, as "version". GitHub gives its list only 60 times an hour to
# one address, which many homes may share, so the link to the newest release is the second way.
newest() {
  local found
  found=$(curl -fsSL "https://api.github.com/repos/$repository/releases?per_page=50" 2>/dev/null |
    tr -d ' \n' | grep -o '"tag_name":"v[0-9.]*"[^{}]*"prerelease":false' |
    sed 's/.*"v\([0-9.]*\)".*/\1/' | sort -V | tail -n 1 || true)
  [ -n "$found" ] || found=$(curl -fsSLI -o /dev/null -w '%{url_effective}' \
    "https://github.com/$repository/releases/latest" 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+$' || true)
  printf '%s' "$found"
}

download() {
  local file from size
  file=opendeploy-$(uname -m)-linux
  from=https://github.com/$repository/releases/download/v$1
  if size=$(curl -fsSLI "$from/$file.gz" 2>/dev/null); then
    size=$(printf '%s' "$size" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ll]ength: *//p' | tail -n 1)
    if [ "${size:-0}" -gt 0 ]; then
      echo "$work/$file.gz $size" >"$work/progress.part"
      mv "$work/progress.part" "$work/progress"
    fi
    curl -fL --progress-bar "$from/$file.gz" -o "$work/$file.gz"
    rm -f "$work/progress"
    gzip -d "$work/$file.gz"
  else
    curl -fL --progress-bar "$from/$file" -o "$work/$file"
  fi
  curl -fsSL "$from/SHA256SUMS" -o "$work/SHA256SUMS"
  (cd "$work" && grep -E " [ *]?$file\$" SHA256SUMS | sha256sum -c -)
  install -m 755 "$work/$file" "$program.new"
}

# In MB, with swap.
memory() { awk '/^(MemTotal|SwapTotal):/ { sum += $2 } END { print int(sum / 1024) }' /proc/meminfo; }

# Lends the machine swap until the program is built.
lend_swap() {
  local free
  free=$(df --output=avail -m "$work" | tail -n 1)
  if [ "$free" -ge $(($1 + 4000)) ]; then
    (umask 077; dd if=/dev/zero of="$work/swap" bs=1M count="$1" status=none)
    if mkswap "$work/swap" >/dev/null && swapon "$work/swap"; then return; fi
  fi
  fail "Building from source needs 4 GB of memory and swap together, and this machine has $(memory) MB. Add a swap file, or build the program on another machine and pass its path as OPENDEPLOY_BINARY."
}

build() {
  local jobs bun
  jobs=$(($(memory) / 2000)); [ "$jobs" -le "$(nproc)" ] || jobs=$(nproc); [ "$jobs" -ge 1 ] || jobs=1
  if command -v apt-get >/dev/null; then packages git gcc libc6-dev ca-certificates unzip
  else packages git gcc glibc-devel unzip; fi
  git clone -q --filter=blob:none --no-checkout "https://github.com/$repository.git" "$work/source"
  git -C "$work/source" -c advice.detachedHead=false checkout -q "${ref:-origin/main}"
  [ -f "$work/source/Cargo.toml" ] || fail "${ref:-main} of $repository does not hold OpenDeploy. Name another branch with OPENDEPLOY_REF."
  if [ -f "$work/source/web/package.json" ]; then
    if command -v bun >/dev/null; then
      bun=$(command -v bun)
    else
      mkdir -p "$work/bun"
      curl -fsSL https://bun.sh/install | BUN_INSTALL="$work/bun" HOME="$work/bun" bash >/dev/null
      bun=$work/bun/bin/bun
    fi
    (cd "$work/source/web" && PATH="$(dirname "$bun"):$PATH" "$bun" install --frozen-lockfile && PATH="$(dirname "$bun"):$PATH" "$bun" run build)
  fi
  export RUSTUP_HOME=$work/rustup CARGO_HOME=$work/cargo
  curl -fsSL "https://static.rust-lang.org/rustup/dist/$(uname -m)-unknown-linux-gnu/rustup-init" -o "$work/rustup-init"
  chmod 755 "$work/rustup-init"
  "$work/rustup-init" -y -q --no-modify-path --profile minimal
  OPENDEPLOY_REPOSITORY=$repository CARGO_PROFILE_RELEASE_LTO=off \
    "$work/cargo/bin/cargo" build --release --locked -j "$jobs" --manifest-path "$work/source/Cargo.toml"
  install -m 755 "$work/source/target/release/opendeploy" "$program.new"
}

if [ -n "${OPENDEPLOY_BINARY:-}" ]; then
  install -m 755 "$OPENDEPLOY_BINARY" "$program.new"
elif [ -z "$ref" ] && version=$(newest) && [ -n "$version" ]; then
  step "Downloading OpenDeploy $version" "OpenDeploy $version is downloaded" download "$version"
else
  if [ "$(memory)" -lt 3500 ]; then
    swap=$((4096 - $(memory)))
    step "Lending this machine $swap MB of swap for the build" "$swap MB of swap are lent for the build" lend_swap "$swap"
  fi
  step "Building from source, which takes a while" "OpenDeploy is built" build
fi
version=$("$program.new" version) || fail "The program does not run on this server."

step "Preparing Docker" "Docker is ready" "$program.new" prepare

take_over() {
  systemctl disable -q --now "$old"
  if docker container inspect "$old-postgres" >/dev/null 2>&1; then docker rename "$old-postgres" opendeploy-postgres; fi
  if [ -d "/var/lib/$old" ]; then mv "/var/lib/$old" /var/lib/opendeploy; fi
  (umask 077; sed 's/^DOKPLOY_REPOSITORY=/OPENDEPLOY_REPOSITORY=/' "/etc/$old.env" >"$settings.part")
  mv "$settings.part" "$settings"
  mv -f "/usr/local/bin/$old" "$program"
  rm -f "/etc/$old.env" "/etc/systemd/system/$old.service"
}
if [ ! -f "$settings" ] && [ -f "/etc/$old.env" ]; then
  step "Taking over the install named $old" "The install named $old is taken over" take_over
fi

# The server that only sets up the files of a new database answers on its socket, not on this address.
await_database() {
  for _ in $(seq 240); do
    if docker exec opendeploy-postgres pg_isready -q -h 127.0.0.1 2>/dev/null; then return; fi
    sleep 0.25
  done
  fail "The database does not start. Look at: docker logs opendeploy-postgres"
}
create_database() {
  if [ -z "$listen" ]; then
    # On a computer with a desktop the browser runs on the same machine.
    if [ -n "$wsl" ] || command -v Xorg Xwayland gnome-shell plasmashell >/dev/null; then listen=127.0.0.1; else listen=0.0.0.0; fi
  fi
  if docker container inspect opendeploy-postgres >/dev/null 2>&1 && ! docker volume inspect opendeploy-postgres >/dev/null 2>&1; then
    fail "A container named opendeploy-postgres exists already. Remove or rename it and run this again."
  fi
  if docker volume inspect opendeploy-postgres >/dev/null 2>&1; then
    fail "There is a database of an earlier install (Docker volume opendeploy-postgres), but its password in $settings is missing. Restore that file, or delete the container and the volume opendeploy-postgres if you do not need the data."
  fi
  if ! docker image inspect postgres:17-alpine >/dev/null 2>&1; then
    echo "Downloading the database. This can take a few minutes."
    for try in 1 2 3; do
      if timeout 600 docker pull -q postgres:17-alpine >/dev/null; then break; fi
      [ "$try" -lt 3 ] || fail "Docker could not download the database. Check the internet connection of this machine and run this again."
      sleep 5
    done
  fi
  database_port=5432
  while taken "$database_port"; do database_port=$((database_port + 1)); done
  password=$(secret)
  (umask 077
   cat >"$settings.part" <<SETTINGS
DATABASE_URL=postgres://opendeploy:$password@127.0.0.1:$database_port/opendeploy
BETTER_AUTH_SECRET=$(secret)
OPENDEPLOY_REPOSITORY=$repository
HOST=$listen
PORT=$port
${OPENDEPLOY_LEAVE_MACHINE:+OPENDEPLOY_LEAVE_MACHINE=1}
SETTINGS
   printf 'POSTGRES_USER=opendeploy\nPOSTGRES_DB=opendeploy\nPOSTGRES_PASSWORD=%s\n' "$password" >"$work/database.env")
  docker run -d --name opendeploy-postgres --restart unless-stopped --env-file "$work/database.env" \
    -p "127.0.0.1:$database_port:5432" -v opendeploy-postgres:/var/lib/postgresql/data postgres:17-alpine \
    postgres -c shared_buffers=32MB -c max_connections=40 -c maintenance_work_mem=32MB -c min_wal_size=32MB -c max_wal_size=256MB -c jit=off >/dev/null || {
    # Left behind, the volume would make every later run stop, because its password is not kept.
    docker rm -f opendeploy-postgres >/dev/null 2>&1 || true
    docker volume rm opendeploy-postgres >/dev/null 2>&1 || true
    fail "The database could not be started. The message of Docker above says why."
  }
  mv "$settings.part" "$settings"
  await_database
}
if [ ! -f "$settings" ]; then step "Creating the database" "The database is ready" create_database; fi
if [ -n "$listen" ]; then
  sed -i "s/^HOST=.*/HOST=$listen/" "$settings"
  if [[ $listen != 127.* && -z ${OPENDEPLOY_LEAVE_MACHINE:-} ]]; then
    if command -v ufw >/dev/null && LC_ALL=C ufw status | grep -q '^Status: active'; then ufw allow "$port/tcp" >/dev/null
    elif command -v firewall-cmd >/dev/null && firewall-cmd -q --state 2>/dev/null; then
      firewall-cmd -q --permanent --add-port="$port/tcp"; firewall-cmd -q --add-port="$port/tcp"
    fi
  fi
fi
before=/var/lib/opendeploy/before-update
keep_before() {
  await_database
  (umask 077; mkdir -p "$before"
   docker exec opendeploy-postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' >"$before/database.dump.part")
  mv "$before/database.dump.part" "$before/database.dump"
  cp "$program" "$before/opendeploy"
}
updated=
if [ -x "$program" ] && ! cmp -s "$program.new" "$program"; then
  updated=yes
  step "Keeping the version from before" "The old version is in $before" keep_before
fi
mv -f "$program.new" "$program"

cat >"$unit" <<UNIT
[Unit]
Description=OpenDeploy
After=network-online.target docker.service
Wants=network-online.target docker.service

[Service]
EnvironmentFile=$settings
Environment=HOME=/root
ExecStart=$program
Restart=always
RestartSec=3
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
UNIT
start() {
  await_database
  systemctl daemon-reload
  systemctl enable -q opendeploy
  systemctl restart opendeploy
  for _ in $(seq 300); do
    if curl -fsS -o /dev/null --noproxy '*' "http://127.0.0.1:$port/login" 2>/dev/null; then return; fi
    sleep 0.2
  done
  fail "OpenDeploy does not answer. Look at: journalctl -u opendeploy"
}
step "Starting OpenDeploy" "OpenDeploy is running" start

if [ -n "$live" ]; then
  used=$(systemctl show opendeploy -p MemoryCurrent --value 2>/dev/null || true)
  if [[ $used =~ ^[0-9]{7,12}$ ]]; then used=", using $((used / 1048576)) MB of memory"; else used=''; fi
  printf '\n  %sOpenDeploy %s is ready%s\n  %s%s in %s seconds%s%s\n' "$bold" "$version" "$plain" \
    "$dim" "$([ -n "$updated" ] && echo Updated || echo Installed)" "$(($(date +%s) - began))" "$used" "$plain"
else
  printf '\n==> OpenDeploy %s is running\n' "$version"
fi
show() { printf '    %s%s%s\n' "$blue" "$1" "$plain"; }
if [ -n "$neighbor" ] && [ "$(docker service inspect dokploy --format '{{.Spec.Mode.Replicated.Replicas}}')" != 0 ]; then
  printf '\n  Dokploy runs on this server too and stays as it is. OpenDeploy can take over its projects,\n  databases and domains whenever you want: sign in and press "Move everything here".\n'
fi
page=/login
# Once there is an owner, this page sends the browser to the login.
if [ "$(curl -s -o /dev/null -w '%{http_code}' --noproxy '*' "http://127.0.0.1:$port/setup")" = 200 ]; then
  page=/setup
  printf '\n  Create your account in the browser now. Whoever does it first owns this server,\n  so the page closes after an hour:\n\n'
else
  printf '\n  Open it in the browser:\n\n'
fi
address=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
if grep -q '^HOST=127\.' "$settings"; then
  show "http://localhost:$port$page"
  if [ -z "$wsl" ]; then
    printf '\n  It only opens on this machine. On a server, run this on your computer first and leave it open:\n\n'
    show "ssh -L $port:127.0.0.1:$port root@${address:-ADDRESS}"
    printf '\n  Or let everybody reach the login: run the installer again with OPENDEPLOY_HOST=0.0.0.0 in front of bash.\n'
  fi
  echo
  exit 0
fi
case $address in
  ''|10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.*)
    outside=$(curl -4fsS --max-time 10 https://api.ipify.org 2>/dev/null || true)
    if [[ $outside =~ ^[0-9.]+$ ]]; then
      show "http://$outside:$port$page"
      printf '\n  Or from the network of this machine:\n\n'
    fi ;;
esac
show "http://${address:-ADDRESS}:$port$page"
printf '\n  %sIf it does not open, allow TCP port %s in the firewall of your provider.%s\n\n' "$dim" "$port" "$plain"
