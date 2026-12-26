#!/usr/bin/env bash
# ─── RepoCiv — Clean shutdown ─────────────────────────────────────────────────
# Reads the lockfile, kills bridge + vite, removes lockfile.
# Safe to run even if processes are already dead.
#
# ⚠ Con la unit `repociv.service` activa (dev-start.sh como supervisor) NO
# uses este script: mata los hijos del supervisor por lockfile/puertos y
# systemd lo lee como fallo. El restart correcto con la unit viva es:
#   systemctl --user restart repociv
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib-stack.sh
source "$REPO_ROOT/scripts/lib-stack.sh"
load_dotenv

CONFIG_DIR="${REPOCIV_CONFIG_DIR:-$HOME/.repociv}"
CONFIG_DIR="${CONFIG_DIR/#\~/$HOME}"
LOCKFILE="$CONFIG_DIR/repociv.lock"
BRIDGE_WS_PORT="${BRIDGE_WS_PORT:-5275}"
REPOCIV_PORT="${REPOCIV_PORT:-${VITE_PORT:-5273}}"

_kill() {
  local pid="$1" label="$2"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    echo "  ⏹ Deteniendo $label (PID $pid)…"
    kill "$pid" 2>/dev/null || true
    # Give it 3 s to exit cleanly, then SIGKILL
    for _ in 1 2 3; do
      sleep 1
      kill -0 "$pid" 2>/dev/null || return 0
    done
    echo "  ✗ $label no terminó — forzando SIGKILL"
    kill -9 "$pid" 2>/dev/null || true
  else
    echo "  ℹ $label (PID ${pid:-?}) ya no existe"
  fi
}

if [[ ! -f "$LOCKFILE" ]]; then
  echo "⚠ No se encontró lockfile en $LOCKFILE — nada que detener."
  # A RepoCiv of this checkout may still hold the ports
  for PORT in "${BRIDGE_PORT:-5274}" "$BRIDGE_WS_PORT" "$REPOCIV_PORT"; do
    free_port "$PORT" || true
  done
  exit 0
fi

BRIDGE_PID=$(grep '^BRIDGE_PID=' "$LOCKFILE" | cut -d= -f2 || true)
VITE_PID=$(grep   '^VITE_PID='   "$LOCKFILE" | cut -d= -f2 || true)

echo "⏹ Deteniendo RepoCiv…"
_kill "${BRIDGE_PID:-}" "bridge"
_kill "${VITE_PID:-}"   "vite"

rm -f "$LOCKFILE"
echo "✔ Lockfile eliminado."
echo "✔ RepoCiv detenido."
