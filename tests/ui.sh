#!/usr/bin/env bash
# Runs the finished program on a GitHub runner and drives it with tests/ui.mjs. WITH_MODEL=true also
# deploys a real SQL Server with tests/databases.mjs and a real AI model with tests/ai.mjs.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
export DATABASE_URL="postgresql:///panel_fixture?host=/var/run/postgresql"
export OPENDEPLOY_LEAVE_MACHINE=1 HOST=127.0.0.1 PORT=3081
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export RUST_LOG=warn UPDATE_URL=http://127.0.0.1:3082/
mkdir -p evidence
docker swarm init --advertise-addr 127.0.0.1 >/dev/null
docker network create --driver overlay --attachable dokploy-network >/dev/null
target/release/opendeploy > "$RUNNER_TEMP/panel.log" 2>&1 &
panel=$!
trap 'kill "$panel" 2>/dev/null || true; tail -n 50 "$RUNNER_TEMP/panel.log"' EXIT
curl -fsS --retry 25 --retry-connrefused --retry-delay 1 "http://$HOST:$PORT/health"
export BASE_URL="http://localhost:$PORT" OWNER_PASSWORD="Aa1!$(openssl rand -hex 18)"
SQL="psql $DATABASE_URL -qc" node "$RUNNER_TEMP/ui.mjs"
if test "${WITH_MODEL:-}" = true; then
  export OWNER_EMAIL=owner@example.test
  node "$RUNNER_TEMP/databases.mjs"
  node "$RUNNER_TEMP/ai.mjs"
fi
