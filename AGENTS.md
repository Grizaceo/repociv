# RepoCiv — Imperial Agent Dashboard

You are inside the **RepoCiv** repository, a Civilization V-style hexagonal dashboard.

**Where you are:** the RepoCiv repository root.
**What this is:** A single-user alpha dashboard for a local agent workspace. It visualizes `~/.hermes/workspace/repos/` as cities, agents as units, and processes as buildings on a hex grid.
**Stack:** TypeScript + Vite (Canvas 2D + WebGL/Three.js) · Python HTTP bridge · DuckDB ledger
**Owner:** RepoCiv maintainers
**Version:** v0.1.0 alpha (la de `package.json`; `docs/SCOPE.md` versiona el
documento de scope aparte) — scope frozen until dogfooding says otherwise.

Key files to know about:
- `README.md` — full overview, architecture, hotkeys
- `docs/SCOPE.md` — what is and isn't in scope (single-user alpha, no multi-tenant)
- `src/game.ts` — main GameState, agent spawning, mission loop
- `server/bridge.py` — HTTP bridge to Hermes/DAVI agents
- `CLAUDE.md` — gstack skill routing rules

When working here, do NOT assume you are in the Hermes upstream repo. You are in RepoCiv.

## MCP Server

RepoCiv expone su bridge como un **MCP server por stdio** (`server/mcp_server.py`).
Esto permite que otras ventanas de Claude Code, Cursor o Codex CLI operen el dashboard como agentes externos.

- 45 tools cubriendo 16 dominios del bridge con tools MCP (agents, external agents, commands, approvals, pending, context, GPU, providers, tasks, kanban, directives, events, WebSocket, wonders, graph-relations, foreign-relations)
- Tools `[MUTATES]` requieren `REPOCIV_TOKEN`; read-only no requieren token
- Los approvals del bridge **no se bypasean** — `command_submit` con `risk=high` cae en cola igual que desde la UI

Para conectar desde otra sesión de Claude Code, añadir en `~/.claude.json`:
```json
{
  "mcpServers": {
    "repociv": {
      "command": "python",
      "args": ["<absolute-path-to-repociv>/server/mcp_server.py"]
    }
  }
}
```

Documentación completa: `docs/MCP.md`.
