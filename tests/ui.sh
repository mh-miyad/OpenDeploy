#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
export DATABASE_URL="postgresql:///panel_fixture?host=/var/run/postgresql"
export OPENDEPLOY_LEAVE_MACHINE=1 HOST=127.0.0.1 PORT=3081
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export OPENDEPLOY_SETUP_TOKEN="$(openssl rand -hex 32)"
export RUST_LOG=warn
mkdir -p evidence
target/release/opendeploy > "$RUNNER_TEMP/panel.log" 2>&1 &
panel=$!
trap 'kill "$panel" 2>/dev/null || true' EXIT
curl -fsS --retry 25 --retry-connrefused --retry-delay 1 "http://$HOST:$PORT/health"
stat -c '%s' target/release/opendeploy > evidence/release-bytes.txt
ps -o rss= -p "$panel" > evidence/idle-kib.txt
node "$RUNNER_TEMP/ui.mjs" "$1"
cat evidence/metrics.json >> "$GITHUB_STEP_SUMMARY"
