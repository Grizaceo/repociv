# shellcheck shell=bash
# Shared by dev-start.sh and dev-stop.sh. Expects REPO_ROOT.

# Loads .env unless REPOCIV_SKIP_DOTENV=1 (the demo and the e2e stack bring their own).
load_dotenv() {
  [[ "${REPOCIV_SKIP_DOTENV:-}" == "1" || ! -f "$REPO_ROOT/.env" ]] && return 0
  set -a
  # shellcheck disable=SC1091
  source "$REPO_ROOT/.env"
  set +a
}

# free_port PORT: stops the process listening on PORT if it was started from this
# checkout. Anything else is left alone and the function fails, so the caller can
# ask for another port instead of closing somebody else's program.
free_port() {
  local port="$1" pid cwd
  command -v lsof >/dev/null 2>&1 || return 0
  for pid in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null || true); do
    cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
    if [[ "$cwd" != "$REPO_ROOT" ]]; then
      echo "✗ El puerto $port lo usa otro programa (PID $pid, en ${cwd:-carpeta desconocida}). No lo toco." >&2
      echo "  Ciérralo tú o elige otro puerto con REPOCIV_PORT, BRIDGE_PORT y BRIDGE_WS_PORT." >&2
      return 1
    fi
    echo "  → Puerto $port ocupado por un RepoCiv anterior (PID $pid): lo detengo."
    kill "$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.5
    done
  done
}
