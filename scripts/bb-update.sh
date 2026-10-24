#!/usr/bin/env bash
# Pull latest bot-browser from git, install deps, rebuild, and redeploy the local stack.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/bot-browser/state"
UPDATE_LOG="${STATE_DIR}/update.log"
UPDATE_STATE="${STATE_DIR}/update-state.json"
ENGINE_ENV="${STATE_DIR}/engine.env"
BB="${REPO_ROOT}/scripts/bb.sh"

mkdir -p "$STATE_DIR"

write_state() {
	local phase="$1" step="$2" message="$3" error="${4:-}"
	local now
	now="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
	UPDATE_STATE="$UPDATE_STATE" PHASE="$phase" STEP="$step" MESSAGE="$message" ERROR="$error" NOW="$now" \
		node -e '
const fs = require("fs");
const path = process.env.UPDATE_STATE;
const phase = process.env.PHASE;
const step = process.env.STEP;
const message = process.env.MESSAGE;
const error = process.env.ERROR || "";
const now = process.env.NOW;
let data = {};
if (fs.existsSync(path)) {
  try { data = JSON.parse(fs.readFileSync(path, "utf8")); } catch {}
}
Object.assign(data, { phase, step, message, error: error || null });
if (phase === "running" && !data.startedAt) data.startedAt = now;
if (phase === "succeeded" || phase === "failed") data.finishedAt = now;
fs.writeFileSync(path, JSON.stringify(data) + "\n");
'
}

STEP=init
on_err() {
	local code=$?
	write_state failed "${STEP}" "Update failed" "exit ${code}"
	rm -f "${STATE_DIR}/update.lock"
	exit "$code"
}
trap on_err ERR

write_state running init "Starting update"

{
	echo "=== bb-update $(date -Is) ==="
	cd "$REPO_ROOT"

	if [[ ! -d .git ]]; then
		echo "not a git repository: $REPO_ROOT"
		exit 2
	fi

	OLD_HEAD="$(git rev-parse HEAD)"
	STEP=fetch
	write_state running fetch "Fetching from origin"
	git fetch origin

	STEP=pull
	write_state running pull "Pulling latest main"
	git pull --ff-only origin main

	NEW_HEAD="$(git rev-parse HEAD)"
	CHANGED="$(git diff --name-only "$OLD_HEAD" "$NEW_HEAD" || true)"

	STEP=npm_install
	write_state running npm_install "Installing npm dependencies"
	setup_node_path() {
		if command -v npm >/dev/null 2>&1; then return 0; fi
		local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
		if [[ -s "$nvm_dir/nvm.sh" ]]; then
			set +u
			# shellcheck source=/dev/null
			. "$nvm_dir/nvm.sh"
			set -u
			nvm use default >/dev/null 2>&1 || nvm use node >/dev/null 2>&1 || true
		fi
	}
	setup_node_path
	npm install

	need_sidecar=0
	if echo "$CHANGED" | grep -qE '^(rust/|vendor/anchortree/)'; then
		need_sidecar=1
	fi
	if [[ -f "$ENGINE_ENV" ]] && grep -q 'BOT_BROWSER_BROWSER_ENGINE=playwright' "$ENGINE_ENV" 2>/dev/null; then
		need_sidecar=0
	fi
	if [[ "$need_sidecar" == 1 ]] && command -v cargo >/dev/null 2>&1; then
		STEP=sidecar
		write_state running sidecar "Building Anchortree sidecar"
		npm run build:anchortree-sidecar
	fi

	STEP=build
	write_state running build "Building TypeScript backend"
	npm run build

	STEP=redeploy
	write_state running redeploy "Restarting backend and extension"
	bash "$BB" redeploy

	STEP=desktop
	write_state running desktop "Refreshing desktop launcher"
	npm run install:desktop >/dev/null 2>&1 || true

	STEP=done
	write_state succeeded done "Update complete — reload the Bot Browser extension"
	echo "=== bb-update done $(date -Is) head=${NEW_HEAD} ==="
} >>"$UPDATE_LOG" 2>&1

rm -f "${STATE_DIR}/update.lock"
