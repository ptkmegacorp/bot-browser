#!/usr/bin/env bash
# Agent Chrome profile: do not offer "Restore pages?" on startup.
set -euo pipefail

PROFILE="${XDG_DATA_HOME:-$HOME/.local/share}/bot-browser/chrome"
PREFS="${PROFILE}/Default/Preferences"

if [[ ! -f "$PREFS" ]]; then
  echo "configure-agent-chrome-profile: no Preferences yet (${PREFS})" >&2
  exit 0
fi

python3 - "$PREFS" <<'PY'
import json
import sys
from pathlib import Path

path = Path(sys.argv[1])
data = json.loads(path.read_text(encoding="utf-8"))

profile = data.setdefault("profile", {})
profile["exit_type"] = "Normal"
profile["exited_cleanly"] = True

session = data.setdefault("session", {})
# 5 = open the new-tab page; 1 = continue where you left off (restore bubble).
session["restore_on_startup"] = 5
session["startup_urls"] = []

data["session"] = session
data["profile"] = profile

path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
print("configure-agent-chrome-profile: exit_type=Normal restore_on_startup=5")
PY

# Drop stale crash-restore session snapshots (safe while Chrome is stopped).
if ! pgrep -f "user-data-dir=${PROFILE}" >/dev/null 2>&1; then
  for f in "Current Session" "Current Tabs" "Last Session" "Last Tabs"; do
    rm -f "${PROFILE}/Default/${f}"
  done
fi
