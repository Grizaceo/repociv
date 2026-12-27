#!/usr/bin/env bash
# ─── RepoCiv — Permanent dev startup ──────────────────────────────────────────
# Usage:
#   ./scripts/dev-start.sh             # bridge + built UI (rebuilds dist/ when sources changed)
#   ./scripts/dev-start.sh --tmux      # start inside a named tmux session
#   ./scripts/dev-start.sh --with-mcp  # start bridge + vite + MCP server (logs → ~/.repociv/logs/mcp.log)
#   REPOCIV_MODE=development ./scripts/dev-start.sh
#                                      # UI with hot reload, to work on RepoCiv itself
#
# Criterion (Fase 8): one command from a cold WSL restart → system ready.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# shellcheck source=scripts/lib-stack.sh
source "$REPO_ROOT/scripts/lib-stack.sh"
load_dotenv

BRIDGE_PORT="${BRIDGE_PORT:-5274}"
BRIDGE_WS_PORT="${BRIDGE_WS_PORT:-5275}"
REPOCIV_PORT="${REPOCIV_PORT:-${VITE_PORT:-5273}}"
export VITE_PORT="${VITE_PORT:-$REPOCIV_PORT}"
# The bridge token is NOT mirrored into VITE_* any more: the UI server's
# /bridge and /repociv-ws proxies attach it server-side (vite.config.ts), so
# it never ships in the browser bundle.
REPOCIV_MODE="${REPOCIV_MODE:-production}"
WITH_MCP=0
for arg in "$@"; do [[ "$arg" == "--with-mcp" ]] && WITH_MCP=1; done
CONFIG_DIR="${REPOCIV_CONFIG_DIR:-$HOME/.repociv}"
CONFIG_DIR="${CONFIG_DIR/#\~/$HOME}"
LOCKFILE="$CONFIG_DIR/repociv.lock"
LOG_DIR="$CONFIG_DIR/logs"

mkdir -p "$CONFIG_DIR" "$LOG_DIR"

# ─── tmux mode ────────────────────────────────────────────────────────────────
if [[ "${1:-}" == "--tmux" ]]; then
  SESSION="repociv"
  if tmux has-session -t "$SESSION" 2>/dev/null; then
    echo "⚡ Adjuntando a sesión tmux '$SESSION' existente…"
    exec tmux attach -t "$SESSION"
  fi
  echo "⚡ Creando sesión tmux '$SESSION'…"
  tmux new-session -d -s "$SESSION" -n repociv "bash '$REPO_ROOT/scripts/dev-start.sh'; exec bash"
  exec tmux attach -t "$SESSION"
fi

# ─── Lockfile check ───────────────────────────────────────────────────────────
_kill_stale() {
  local pid="$1" label="$2"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    echo "  → Terminando proceso $label anterior (PID $pid)…"
    kill "$pid" 2>/dev/null || true
    sleep 1
    kill -9 "$pid" 2>/dev/null || true
  fi
}

if [[ -f "$LOCKFILE" ]]; then
  echo "⚠ Lockfile encontrado: $LOCKFILE"
  PREV_BRIDGE=$(grep '^BRIDGE_PID=' "$LOCKFILE" | cut -d= -f2 || true)
  PREV_VITE=$(grep '^VITE_PID='   "$LOCKFILE" | cut -d= -f2 || true)
  _kill_stale "${PREV_BRIDGE:-}" "bridge"
  _kill_stale "${PREV_VITE:-}"   "vite"
  rm -f "$LOCKFILE"
  echo "  → Lockfile limpiado."
fi

# ─── Leftovers of a previous run on the ports ─────────────────────────────────
for PORT in "$BRIDGE_PORT" "$BRIDGE_WS_PORT" "$REPOCIV_PORT"; do
  free_port "$PORT" || exit 1
done

# ─── Dependencies (first run only) ───────────────────────────────────────────
if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
  echo "▶ Instalando dependencias de la interfaz (npm ci)…"
  npm ci --no-audit --no-fund
fi
if [[ ! -d "$REPO_ROOT/.venv" ]]; then
  echo "▶ Creando entorno virtual Python (.venv)…"
  python3 -m venv "$REPO_ROOT/.venv"
fi
# shellcheck disable=SC1091
source "$REPO_ROOT/.venv/bin/activate"
if ! python3 -c 'import duckdb, pydantic, websockets, yaml' 2>/dev/null; then
  echo "▶ Instalando dependencias del servidor (requirements.lock)…"
  python3 -m pip install -q -r "$REPO_ROOT/requirements.lock"
fi

# ─── Start bridge ─────────────────────────────────────────────────────────────
echo "▶ Iniciando bridge (puerto $BRIDGE_PORT)…"
python3 -m server.bridge \
  >> "$LOG_DIR/bridge.log" 2>&1 &
BRIDGE_PID=$!

# ─── Start the UI server ──────────────────────────────────────────────────────
if [[ "$REPOCIV_MODE" == "production" ]]; then
  # Production: the built bundle, no HMR websocket, no watcher over the
  # checkout (running checks or editing files never reloads live tabs).
  if [[ ! -f dist/index.html || -n "$(find .env index.html package-lock.json public shared src vite.config.ts vite-plugins -newer dist/index.html -print -quit 2>/dev/null)" ]]; then
    echo "▶ Construyendo la interfaz (solo cuando cambió el código)…"
    node_modules/.bin/vite build >> "$LOG_DIR/vite.log" 2>&1
  fi
  echo "▶ Iniciando la interfaz (puerto $REPOCIV_PORT)…"
  node_modules/.bin/vite preview --port "$REPOCIV_PORT" --strictPort \
    >> "$LOG_DIR/vite.log" 2>&1 &
else
  echo "▶ Iniciando la interfaz con recarga en vivo (puerto $REPOCIV_PORT)…"
  # Not through npm: the PID below has to be the server, or stopping it leaves it running.
  node_modules/.bin/vite \
    >> "$LOG_DIR/vite.log" 2>&1 &
fi
VITE_PID=$!

# ─── MCP server (opcional) ────────────────────────────────────────────────────
MCP_PID=""
if [[ "$WITH_MCP" -eq 1 ]]; then
  echo "▶ Iniciando MCP server (stdio, background)…"
  python3 -m server.mcp_server \
    >> "$LOG_DIR/mcp.log" 2>&1 &
  MCP_PID=$!
  echo "  → MCP PID: $MCP_PID  Log: $LOG_DIR/mcp.log"
fi

# ─── Write lockfile ───────────────────────────────────────────────────────────
cat > "$LOCKFILE" <<EOF
BRIDGE_PID=$BRIDGE_PID
VITE_PID=$VITE_PID
MCP_PID=${MCP_PID:-}
BRIDGE_PORT=$BRIDGE_PORT
REPOCIV_PORT=$REPOCIV_PORT
STARTED_AT=$(date +%s)
EOF
echo "  → Lockfile: $LOCKFILE"

# ─── Graceful cleanup on exit ─────────────────────────────────────────────────
_cleanup() {
  echo ""
  echo "⏹ Deteniendo RepoCiv…"
  kill "$BRIDGE_PID" 2>/dev/null || true
  kill "$VITE_PID"   2>/dev/null || true
  [[ -n "${MCP_PID:-}" ]] && kill "$MCP_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -f "$LOCKFILE"
  echo "✔ Limpieza completa."
}
# EXIT does the cleanup; INT/TERM just exit 0 so a normal `systemctl stop`
# is not recorded as a failure (status=143) on every shutdown.
trap _cleanup EXIT
trap 'exit 0' SIGINT SIGTERM

# ─── Wait for bridge to be ready ─────────────────────────────────────────────
echo "⏳ Esperando que el bridge esté listo…"
READY=0
for _ in $(seq 1 20); do
  if curl -sf "http://localhost:$BRIDGE_PORT/health" > /dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.5
done

if [[ "$READY" -eq 0 ]]; then
  echo "✗ Bridge no respondió en 10s. Ver $LOG_DIR/bridge.log"
  exit 1
fi
echo "✔ Bridge listo."
# The box below invites to open the UI, so it has to be listening by then.
for _ in $(seq 1 40); do
  curl -s -o /dev/null "http://localhost:$REPOCIV_PORT/" && break
  sleep 0.25
done

# ─── Smoke test ───────────────────────────────────────────────────────────────
echo "▶ Ejecutando smoke test…"
if bash "$REPO_ROOT/scripts/smoke-test.sh" > /dev/null 2>&1; then
  echo "✔ Smoke test OK."
else
  echo "⚠ Smoke test falló — el sistema puede estar degradado."
fi

# ─── Summary ─────────────────────────────────────────────────────────────────
echo ""
echo "╭─ RepoCiv ─────────────────────────────────────────╮"
echo "│  UI:      http://localhost:$REPOCIV_PORT               │"
echo "│  Bridge:  http://localhost:$BRIDGE_PORT             │"
echo "│  Logs:    $LOG_DIR"
echo "│  PIDs:    bridge=$BRIDGE_PID  vite=$VITE_PID${MCP_PID:+  mcp=$MCP_PID}"
echo "│  Ctrl+C para detener                              │"
echo "╰───────────────────────────────────────────────────╯"

# ─── Keep alive — monitor child processes ────────────────────────────────────
while true; do
  if ! kill -0 "$BRIDGE_PID" 2>/dev/null; then
    echo "✗ Bridge (PID $BRIDGE_PID) murió — revisa $LOG_DIR/bridge.log"
    exit 1
  fi
  if ! kill -0 "$VITE_PID" 2>/dev/null; then
    echo "✗ Vite (PID $VITE_PID) murió — revisa $LOG_DIR/vite.log"
    exit 1
  fi
  sleep 5
done
