#!/usr/bin/env bash
# The left half of the screen: a root terminal on a fresh server.
product=$1 S=/tmp/stage here=$(dirname "$(readlink -f "$0")")
cd /root; clear
mark() { echo "$1 $(date +%s.%N)" >> $S/times; }
say() {
  printf '\e[1;32mroot@server\e[0m:\e[1;34m~\e[0m# '
  for ((i = 0; i < ${#1}; i++)); do printf '%s' "${1:i:1}"; sleep .018; done
  sleep .4; echo
}
run() { say "$1"; eval "$1"; }
wait_for() { until [ -e "$S/$1" ]; do sleep .2; done; }
docker() { command docker "$@"; }
free -m | awk '/^Mem/{print $7}' > $S/free-before
sleep 2
run "nproc; free -h | head -n 2"
mark install
case $product in
  dokploy) port=3000; run "curl -sSL https://dokploy.com/install.sh | sh" ;;
  coolify) port=8000; run "curl -fsSL https://cdn.coollabs.io/coolify/install.sh | bash" ;;
  opendeploy) port=3000; run "curl -fsSLO https://raw.githubusercontent.com/mh-miyad/OpenDeploy/main/install.sh && bash install.sh" ;;
esac
until curl -s -o /dev/null -m 3 -w '%{http_code}' "http://localhost:$port/" | grep -qE '^(200|30.)$'; do sleep .25; done
mark ready
took=$(awk '/^install/{a=$2}/^ready/{b=$2}END{printf "%.0f",b-a}' $S/times)
printf '\n\e[1;33mInstalled and answering after %s seconds\e[0m\n\n' "$took"
touch $S/ready
wait_for signed-in
bash "$here/prepare.sh" "$product" > $S/prepare.log 2>&1
sleep 30
clear
run "docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}'"
[ $product = opendeploy ] && run "systemctl status opendeploy | grep Memory"
free -m | awk '/^Mem/{print $7}' > $S/free-after
sleep 3; echo
say "./load-test  # 11 projects, 32 requests at once"
mark load
python3 -I "$here/bench.py" $product $port
mark loaded
touch $S/loaded
wait_for done
sleep 2
