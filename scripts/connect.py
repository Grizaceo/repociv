#!/usr/bin/env python3
"""Connect RepoCiv's MCP server to your agentic CLIs from the console.

    npm run connect                         # estado de todos los CLIs
    npm run connect -- --client codex       # conectar uno
    npm run connect -- --client codex --disconnect
    npm run connect -- --all                # conectar todos los detectados

Same logic as Configuración → Conexiones in the interface
(server/agent_connect.py): backup before writing, no duplicate entries.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from server import agent_connect as ac  # noqa: E402


def _line(row: dict) -> str:
    if row["error"]:
        state = f"error: {row['error']}"
    elif row["connected"]:
        state = "conectado" if row["upToDate"] else "conectado (desactualizado, vuelve a conectar)"
    elif row["detected"]:
        state = "detectado, sin conectar"
    else:
        state = "no instalado"
    return f"  {row['id']:<12} {state:<44} {row['configPath']}"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="npm run connect --", description=__doc__.splitlines()[0])
    p.add_argument("--client", choices=sorted(ac.CLIENTS))
    p.add_argument("--all", action="store_true", help="conectar todos los CLIs detectados")
    p.add_argument("--disconnect", action="store_true")
    args = p.parse_args(argv)

    targets: list[str]
    if args.client:
        targets = [args.client]
    elif args.all:
        targets = [r["id"] for r in ac.status_all() if r["detected"]]
    else:
        print("CLIs agénticos:")
        for row in ac.status_all():
            print(_line(row))
        return 0

    code = 0
    for cid in targets:
        try:
            res = ac.disconnect(cid) if args.disconnect else ac.connect(cid)
        except ac.ConnectError as exc:
            print(f"✗ {cid}: {exc}", file=sys.stderr)
            code = 1
            continue
        verb = "desconectado" if args.disconnect else "conectado"
        if not res["changed"]:
            print(f"= {cid}: sin cambios ({res['configPath']})")
        else:
            extra = f" · respaldo: {res['backup']}" if res["backup"] else ""
            print(f"✓ {cid}: {verb} ({res['configPath']}){extra}")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
