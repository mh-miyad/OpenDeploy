#!/usr/bin/env bash
# Runs the finished program on a GitHub runner and drives it with tests/ui.mjs.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
export DATABASE_URL="postgresql:///panel_fixture?host=/var/run/postgresql"
export OPENDEPLOY_LEAVE_MACHINE=1 HOST=127.0.0.1 PORT=3081
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export OPENDEPLOY_SETUP_TOKEN="$(openssl rand -hex 32)"
export RUST_LOG=warn
mkdir -p evidence
docker swarm init --advertise-addr 127.0.0.1 >/dev/null
docker network create --driver overlay --attachable dokploy-network >/dev/null
target/release/opendeploy > "$RUNNER_TEMP/panel.log" 2>&1 &
panel=$!
trap 'kill "$panel" 2>/dev/null || true; tail -n 50 "$RUNNER_TEMP/panel.log"' EXIT
curl -fsS --retry 25 --retry-connrefused --retry-delay 1 "http://$HOST:$PORT/health"
BASE_URL="http://localhost:$PORT" node "$RUNNER_TEMP/ui.mjs"
