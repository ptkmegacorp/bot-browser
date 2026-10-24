#!/usr/bin/env bash
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${BOT_BROWSER_PORT:-9477}"
HOST="${BOT_BROWSER_HOST:-127.0.0.1}"
PROFILE="${XDG_DATA_HOME:-$HOME/.local/share}/bot-browser/chrome"
STATE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/bot-browser/state"
ENGINE_ENV="${STATE_DIR}/engine.env"
EXT_DIR="${BOT_BROWSER_EXTENSION_PATH:-$REPO_ROOT/extension}"
WELCOME="http://${HOST}:${PORT}/fixtures/welcome.html"
LAUNCH_LOG="${STATE_DIR}/launcher.log"
CDP_URL="http://127.0.0.1:9333/json/version"

# Rofi / .desktop launches skip login-shell PATH (no nvm). Find npm before starting backend.
setup_node_path() {
	if command -v npm >/dev/null 2>&1; then
		return 0
	fi
	local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
	if [[ -s "$nvm_dir/nvm.sh" ]]; then
		set +u
		# shellcheck source=/dev/null
		. "$nvm_dir/nvm.sh"
		set -u
		nvm use default >/dev/null 2>&1 || nvm use node >/dev/null 2>&1 || true
	fi
	if command -v npm >/dev/null 2>&1; then
		return 0
	fi
	local npm_bin
	npm_bin="$(ls -d "$nvm_dir/versions/node"/v*/bin 2>/dev/null | sort -V | tail -1)"
	if [[ -n "$npm_bin" ]]; then
		export PATH="$npm_bin:$PATH"
	fi
	if ! command -v npm >/dev/null 2>&1; then
		echo "bot-browser: npm not found (install Node 20+ or nvm)." >&2
		if command -v notify-send >/dev/null 2>&1; then
			notify-send "Bot Browser" "npm not found. Install Node 20+ or set PATH."
		fi
		exit 127
	fi
}

chrome_extension_args() {
	if [[ -f "$EXT_DIR/manifest.json" ]]; then
		echo "--enable-unsafe-extension-debugging"
	fi
}

chrome_running() {
	pgrep -f "user-data-dir=${PROFILE}" >/dev/null 2>&1
}

backend_healthy() {
	curl -sf "http://${HOST}:${PORT}/health" >/dev/null 2>&1
}

cdp_ready() {
	curl -sf "$CDP_URL" >/dev/null 2>&1
}

wait_for_cdp() {
	local i
	for i in $(seq 1 40); do
		if cdp_ready; then
			return 0
		fi
		sleep 0.5
	done
	echo "bot-browser: Chrome CDP not ready on :9333" >&2
	return 1
}

pairing_token() {
	local f="${STATE_DIR}/chrome-runtime.json"
	[[ -f "$f" ]] || return 1
	sed -n 's/.*"pairingToken"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$f" | head -1
}

# Chrome 137+ ignores --load-extension. Ask the already-running backend to
# loadUnpacked over CDP. Uses curl only — dock PATH has no node/npx.
ensure_extension_loaded() {
	mkdir -p "$STATE_DIR"
	if ! backend_healthy; then
		echo "bot-browser: backend not healthy; cannot load extension" >>"$LAUNCH_LOG"
		return 1
	fi
	if ! wait_for_cdp; then
		echo "bot-browser: CDP wait failed" >>"$LAUNCH_LOG"
		return 1
	fi
	local token
	token="$(pairing_token || true)"
	if [[ -z "$token" ]]; then
		echo "bot-browser: missing pairing token in ${STATE_DIR}/chrome-runtime.json" >>"$LAUNCH_LOG"
		return 1
	fi
	local out
	if ! out="$(curl -sf -X POST \
		-H "X-Bot-Browser-Token: ${token}" \
		"http://${HOST}:${PORT}/api/extension/ensure")"; then
		echo "bot-browser: /api/extension/ensure failed: ${out}" >>"$LAUNCH_LOG"
		return 1
	fi
	echo "bot-browser: extension ensure ${out}" >>"$LAUNCH_LOG"
}

open_agent_chat_panel() {
	if [[ "${BOT_BROWSER_OPEN_CHAT:-1}" == "0" ]]; then
		return 0
	fi
	setup_node_path
	local tsx="$REPO_ROOT/node_modules/.bin/tsx"
	if [[ ! -x "$tsx" ]]; then
		echo "bot-browser: tsx missing; cannot open Agent chat panel" >>"$LAUNCH_LOG"
		return 1
	fi
	if ! "$tsx" "$REPO_ROOT/scripts/open-agent-chat.mts" >>"$LAUNCH_LOG" 2>&1; then
		echo "bot-browser: open-agent-chat failed (see ${LAUNCH_LOG})" >>"$LAUNCH_LOG"
		return 1
	fi
	return 0
}

# Start Chrome outside our shell session. Never use systemd-run --scope without
# --no-block: that waits until Chrome exits, so extension load never runs.
launch_detached_chrome() {
	local use_cdp="${1:-0}"
	local -a cmd=(
		/usr/bin/google-chrome
		--user-data-dir="$PROFILE"
		--class=BotBrowser
		--no-first-run
		--no-default-browser-check
		--hide-crash-restore-bubble
	)
	# shellcheck disable=SC2207
	local ext_flags=($(chrome_extension_args))
	[[ ${#ext_flags[@]} -gt 0 ]] && cmd+=("${ext_flags[@]}")
	if [[ "$use_cdp" == "1" ]]; then
		cmd+=(--remote-debugging-port=9333)
	fi
	cmd+=("$WELCOME")

	# --scope waits until Chrome exits even with --no-block. Use a transient
	# service (--no-block) or setsid so the launcher can load the extension.
	if command -v setsid >/dev/null 2>&1; then
		setsid -f -- "${cmd[@]}" >/dev/null 2>&1
		return 0
	fi
	if command -v systemd-run >/dev/null 2>&1; then
		systemd-run --user --no-block --collect --quiet -- "${cmd[@]}" >/dev/null 2>&1 || true
		return 0
	fi
	nohup "${cmd[@]}" >/dev/null 2>&1 &
	disown -a 2>/dev/null || true
}

open_agent_chrome() {
	launch_detached_chrome 0
}

notify() {
	if command -v notify-send >/dev/null 2>&1; then
		notify-send "Bot Browser" "$1"
	fi
}

"$REPO_ROOT/scripts/configure-agent-chrome-profile.sh" || true

if chrome_running; then
	open_agent_chrome || true
	if ensure_extension_loaded; then
		if open_agent_chat_panel; then
			notify "Agent Chrome is open."
		else
			notify "Chrome is open; could not open Agent chat (Ctrl+Shift+Y). See ${LAUNCH_LOG}."
		fi
	else
		notify "Chrome opened, but the Bot Browser extension could not be loaded. Check ${LAUNCH_LOG}."
	fi
	exit 0
fi

if backend_healthy; then
	launch_detached_chrome 1
	if ensure_extension_loaded; then
		if open_agent_chat_panel; then
			notify "Reopened Agent Chrome."
		else
			notify "Chrome reopened; could not open Agent chat (Ctrl+Shift+Y). See ${LAUNCH_LOG}."
		fi
	else
		notify "Chrome started, but the Bot Browser extension could not be loaded. Check ${LAUNCH_LOG}."
	fi
	exit 0
fi

notify "Starting backend and Agent Chrome…"

BACKEND_LOG="${STATE_DIR}/backend.log"
if ! "$REPO_ROOT/scripts/bb.sh" start-backend >>"$LAUNCH_LOG" 2>&1; then
	notify "Backend failed to start. See ${BACKEND_LOG}."
	exit 1
fi

launch_detached_chrome 1
if ensure_extension_loaded; then
	if open_agent_chat_panel; then
		notify "Bot Browser is ready."
	else
		notify "Backend ready; could not open Agent chat (Ctrl+Shift+Y). See ${LAUNCH_LOG}."
	fi
else
	notify "Chrome started, but the Bot Browser extension could not be loaded. Check ${LAUNCH_LOG}."
fi
exit 0
