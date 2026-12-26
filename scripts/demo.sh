#!/usr/bin/env bash
# ─── RepoCiv — demo with sample repos ─────────────────────────────────────────
# Usage: npm run demo            (another folder: npm run demo -- ~/projects)
#
# Opens the dashboard on demo-workspace/ without Hermes, tokens or a .env file.
# Settings, events and logs go to a temporary folder that is deleted on exit, and
# the ports differ from the real stack, so both can run at once.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "${1:-$REPO_ROOT/demo-workspace}" && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/repociv-demo.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

node "$REPO_ROOT/scripts/seed-demo-state.mjs" "$ROOT" "$TMP/state.json"

export REPOCIV_SKIP_DOTENV=1
export REPOCIV_MAP_ROOT="$ROOT" WORKSPACE_ROOT="$ROOT" REPOCIV_REPOS_ROOT="$ROOT"
export REPOCIV_STATE_FILE="$TMP/state.json" REPOCIV_CONFIG_DIR="$TMP/repociv" XDG_STATE_HOME="$TMP/xdg"
export REPOCIV_PORT="${REPOCIV_PORT:-5473}" BRIDGE_PORT="${BRIDGE_PORT:-5474}" BRIDGE_WS_PORT="${BRIDGE_WS_PORT:-5475}"
export VITE_PORT="$REPOCIV_PORT"
unset REPOCIV_TOKEN REPOCIV_REMOTE

# Not exec: the trap above still has to run. Ctrl+C reaches both.
bash "$REPO_ROOT/scripts/dev-start.sh" || exit $?
