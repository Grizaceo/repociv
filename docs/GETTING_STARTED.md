# Getting Started with RepoCiv

> A step-by-step tutorial for setting up RepoCiv for the first time,
> navigating the hex map, and running your first agent mission.

> ⚠️ **Single-operator model — DO NOT share your instance.**
>
> RepoCiv is designed for **one operator on one machine**. The bridge
> trusts any request that presents a valid `REPOCIV_TOKEN`, and the
> agent runner launches harnesses with `--dangerously-skip-permissions`.
> Whoever holds the token can execute arbitrary commands on the host.
> Exposing RepoCiv on a shared or public network is out of scope and
> unsafe. See [SECURITY.md](../SECURITY.md#security-policy) for the
> full model and remote-mode requirements.

---

## 1. Try the demo

| Needs | Version | Check |
|---|---|---|
| Git | 2.x | `git --version` |
| Node.js | 22.13 or newer (CI runs 24, see `.nvmrc`) | `node --version` |
| Python, with `venv` | 3.11 or newer | `python3 --version` |

On Debian and Ubuntu `venv` is a separate package: `sudo apt install python3-venv`.
On Windows, work inside WSL.

```bash
git clone --depth 1 https://github.com/Grizaceo/repociv.git
cd repociv
npm run demo
```

The first run installs both sets of dependencies inside the folder
(`node_modules/` and `.venv/`). When the box with the addresses appears, open
`http://localhost:5473`. You should see a hex map with three cities:
`pipeline-utils`, `sentinel-flask` and `taskforge`.

The demo stores its state in a temporary folder that is deleted on `Ctrl+C`, uses
its own ports, and ignores `.env`, so it never mixes with a real installation.

---

## 2. Run it on your repos

```bash
cp .env.example .env
# edit .env: REPOCIV_MAP_ROOT=~/projects   (each subfolder becomes a city)
npm start
```

Open `http://localhost:5273`. On the first load a guide lists the folders it
found and lets you choose which ones to show.

| Command | What it does |
|---|---|
| `npm start` | Starts the bridge and the UI, and checks they answer. Builds the UI first when its code changed |
| `npm start -- --tmux` | The same, inside a tmux session you can detach from |
| `npm stop` | Stops both |
| `npm run health` | Says whether each part is healthy |

The settings most people touch:

| Variable | Default | Purpose |
|----------|---------|---------|
| `REPOCIV_MAP_ROOT` | (empty) | Folder whose subfolders become cities. Falls back to `WORKSPACE_ROOT` |
| `REPOCIV_PORT` / `BRIDGE_PORT` / `BRIDGE_WS_PORT` | 5273 / 5274 / 5275 | UI, bridge and WebSocket ports |
| `REPOCIV_TOKEN` | (empty) | Empty means localhost only, no login. Required for remote access |
| `HERMES_URL` | `http://localhost:8642/v1/chat/completions` | Hermes gateway, only if you use Hermes |
| `REPOCIV_CONFIG_DIR` | `~/.repociv` | Where RepoCiv keeps its own state |

To run the two processes by hand, for example while developing:

```bash
source .venv/bin/activate && python3 -m server.bridge   # terminal 1
npm run dev                                             # terminal 2
```

---

## 3. Connect an agent

The map works without any agent. To give orders you need at least one CLI
installed and signed in on the same machine: Claude Code, Codex, Cursor,
OpenClaw or Hermes. `npm run connect` lists the ones RepoCiv found and can give
them RepoCiv's tools (MCP); the same list is under **Settings (`F11`) → Conexiones**.

If you also want the sessions you open in your own terminal to appear on the
map, install the position hooks: [HARNESS_HOOKS.md](HARNESS_HOOKS.md).

---

## Optional: install it as a desktop app (Omarchy / Linux)

RepoCiv is not a hosted site, so a plain browser shortcut opens a dead page
whenever the stack is down. `scripts/repociv-app.sh` handles that: it starts
`scripts/dev-start.sh` detached if the port is not answering, waits for it, and
then opens — or focuses — the app window.

On Omarchy, register it once:

```bash
rsvg-convert -w 256 -h 256 public/repociv-icon.svg -o /tmp/repociv.png
omarchy webapp install RepoCiv http://localhost:5273 /tmp/repociv.png \
  "$PWD/scripts/repociv-app.sh"
```

That writes `~/.local/share/applications/RepoCiv.desktop` and the icon under
`~/.local/share/icons/`; RepoCiv then shows up in the launcher like any other
app. Remove it with `omarchy webapp remove RepoCiv`.

On another desktop, write the same `.desktop` entry by hand with
`Exec=<repo>/scripts/repociv-app.sh` — the script only needs `curl` and, for
the window itself, `omarchy-launch-or-focus-webapp` (swap in your browser's
`--app=` invocation otherwise).

Starting the app at login is deliberately **not** part of this: the stack is a
dev server, and it should come up when you ask for it.

---

## First Steps: Navigating the Map

### Mouse Controls

| Action | Result |
|--------|--------|
| Left-click on empty hex | Select tile (shows info in side panel) |
| Left-click on city | Select city (opens city info) |
| Left-click on agent unit | Select unit (shows agent details) |
| Left-drag | Pan the map |
| Scroll wheel | Zoom in/out |

### Keyboard Controls

| Key | Action |
|-----|--------|
| `Ctrl+E` / `Ctrl+X` / `Ctrl+Q` / `R` | New Claude / Codex / Hermes / Cursor session |
| Arrows, `W` `A` `S` `D` | Move the camera |
| `Q` / `E` | Rotate the 3D map |
| `2` / `3` | Switch between the 2D and 3D map |
| `Space` | Go to the next idle agent |
| `Tab` | Go through all active sessions |
| `Ctrl+A` | Pending approvals |
| `F6` / `F9` / `F10` / `F11` | Kanban, tasks, activity log, settings |
| `?` | The full list |

### Starting your first session

1. Press `Ctrl+E` (Claude) or the shortcut of the CLI you have.
2. Choose the repo and confirm. A unit appears next to that city.
3. Write to it in the side panel. Out of the box, sending a message counts as approving it. To review each order first, turn off **Auto-aprobar comandos de chat** in Settings (`F11`); orders then wait in **Aprobaciones** (`Ctrl+A`).

### Switching to Local View

1. **Double-click** a city on the macro map
2. The view zooms into the city interior
3. Files and directories are shown as workbenches on a grid
4. Agents walk between workbenches based on priority scores
5. Press **Esc** to return to the macro map

---

## Sending work through the API

Anything the UI does goes through the bridge, so a script can do it too:

```bash
curl -X POST http://localhost:5274/commands \
  -H "Content-Type: application/json" \
  -d '{
    "type": "inspect_repo",
    "target": "my-repo",
    "payload": { "task": "review this repo for outdated documentation" }
  }'
```

Add `-H "X-RepoCiv-Token: <token>"` if you set `REPOCIV_TOKEN`. The order shows
up on the map and its history in the activity log (`F10`). The full reference is
in [API.md](API.md).

---

## Troubleshooting

### Bridge won't start

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `El puerto … lo usa otro programa` | Something else listens on that port | Close it, or set `REPOCIV_PORT`, `BRIDGE_PORT` and `BRIDGE_WS_PORT` in `.env` |
| `ModuleNotFoundError` | Missing dependency | `source .venv/bin/activate && pip install -r requirements.txt` |
| `duckdb not found` | Missing DuckDB | `pip install duckdb` — DuckDB is **required** for the event ledger |

### Frontend shows "Bridge offline"

1. Check the bridge is running: `curl http://localhost:5274/health`
2. Expected response: `{"ok": true, ...}`
3. If there is no response, run `npm start` and read `~/.repociv/logs/`
4. The frontend proxies `/bridge` to `localhost:5274` via Vite proxy

### Map is empty / no cities showing

1. Check `REPOCIV_MAP_ROOT` in `.env`: it must point to a folder that contains
   your repos, not to a repo
2. Open the onboarding guide again and check which repos are selected

### SSE events not streaming

1. Check the bridge logs for errors
2. Test with curl: `curl -N -H "Accept: text/event-stream" http://localhost:5274/events`
3. If curl works but the browser doesn't, check for browser SSE limits
   (most browsers support 6 concurrent SSE connections)

### Tests and the live bridge

The backend suite is hermetic: `conftest.py` redirects `HOME`,
`REPOCIV_CONFIG_DIR` and `XDG_*` to a temporary directory and sets
`REPOCIV_SKIP_DOTENV=1`, so `python3 -m pytest server/ -q` never touches the live
`~/.repociv` (events, security log, token ledger, DuckDB lock) even while the
bridge is running. Every store resolves its path through
`server/state_paths.py`; `server/test_state_paths.py` fails if a module
hardcodes `~/.repociv` again.

---

## Running Tests

```bash
# Full check (typecheck + lint + tests + build + budgets)
./scripts/check.sh

# Or individually:
# Frontend tests (Vitest)
npm test -- --run

# Backend tests (pytest)
source .venv/bin/activate
python3 -m pytest server/ -q
```

---

## Maravillas (conectar servicios iframe)

**Nada viene pre-instalado.** El mapa arranca solo con La Gaceta (nativa).
Cualquier servicio web local apto para iframe — un dashboard, una app, un
panel — se conecta como **Maravilla** y RepoCiv puede levantarlo y embeberlo
sin que abras terminales.

**Conectar:** abrí el **Palacio** (doble clic en la capital) → pestaña
**Maravillas**. RepoCiv **no trae ninguna pre-instalada**: la pestaña es la guía
para conectar la tuya. El manifiesto se escribe en `~/.repociv/wonders/<id>.json`
y describe la URL del iframe, el health-check, y un bloque opcional `launch`
con el comando que RepoCiv usa para levantar su servidor. Guía completa en
[`CUSTOM_WONDERS.md`](./CUSTOM_WONDERS.md).

Una vez conectada, aparece como pestaña del Palacio y como tile propio en el
anillo alrededor de la capital.

### Arranque automático

Si tu manifiesto lleva bloque `launch`, RepoCiv levanta la maravilla sola:

1. Abrí RepoCiv con `./scripts/dev-start.sh`.
2. Al boot, el bridge hace `POST /api/wonders/<id>/launch` en background, y la
   viñeta muestra "⚙️ Levantando la maravilla…" mientras sondea `launch-status`
   hasta que `ready.api` **y** `ready.ui` respondan.
3. Cuando `ready === true`, el iframe monta la URL UI resuelta.
4. Si hay timeout (60s) o error, cae al empty state con botón "Levantar de nuevo".

Si ya arrancaste el servidor a mano, RepoCiv lo **adopta** en vez de spawnear
una segunda copia: la comprobación de salud previa al launch detecta que API y
UI ya responden.

Sin bloque `launch`, la maravilla se embebe igual pero tenés que arrancar su
servidor vos.

---

## Docker: agentes aislados (opcional)

Para correr el dashboard en Docker, ver [DOCKER.md](DOCKER.md). La imagen
`repociv-agent` es otra cosa: sirve para ejecutar misiones WORKER en contenedor cuando el bridge
tiene `REPOCIV_AGENT_CONTAINER=1` (ver `server/container_runtime.py`).

```bash
./scripts/build-agent-image.sh
# En .env del bridge:
# REPOCIV_AGENT_CONTAINER=1
# REPOCIV_AGENT_IMAGE=repociv-agent:latest
```

La imagen por defecto es un contenedor base **sin LLM**. Para un agente real,
extiende `Dockerfile.agent` con tu CLI (Claude Code, Codex, etc.) y define
`REPOCIV_AGENT_CMD` como comando confiable (se parsea como argv, sin `sh -c`).
Si solo quieres un smoke test del contenedor, usa `REPOCIV_CONTAINER_STUB=1`.

Política aplicada por el bridge: `--network none`, bind read-only del repo objetivo,
tmpfs en `/tmp/workspace`, sin montar `.env` ni `~/.ssh` del host.

---

## Next Steps

- Read [PUBLIC_ARCHITECTURE.md](PUBLIC_ARCHITECTURE.md) for a deep dive into
  how RepoCiv works internally
- Read [SCOPE.md](SCOPE.md) for what's in and out of scope
- Read [API.md](API.md) for the full HTTP endpoint reference
- Read [HARNESS_HOOKS.md](HARNESS_HOOKS.md) to install position hooks so your
  CLI (Claude Code, Codex, Hermes, Devin, mcode, OpenCode) shows up as a unit
  on the map
- Check the hotkeys list with `?` in the dashboard
