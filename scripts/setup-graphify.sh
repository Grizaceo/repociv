#!/usr/bin/env bash
# Configura graphify para este clon: hooks y skill locales de Claude Code
# (.claude/ no se versiona) y el grafo en graphify-out/. Todo corre en local, sin LLM.
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v graphify >/dev/null 2>&1; then
  echo "Falta graphify. Instálalo con: uv tool install graphifyy   (o: pipx install graphifyy)" >&2
  exit 1
fi

graphify install --project --platform claude
graphify update .

echo "Listo. Abre una sesión nueva de Claude Code en este repo para que tome los hooks."
