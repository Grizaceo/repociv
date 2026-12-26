# demo-workspace — seeded demo map (synthetic repos only)

This directory is what `npm run demo` shows. Every subdirectory becomes
a city on the RepoCiv hex map. **All seed repos here are synthetic** — small,
self-contained fixtures written for the demo; nothing is copied from any
private or production workspace.

| City | Contents | Demo story |
|---|---|---|
| `sentinel-flask/` | Tiny Flask API with a pagination bug | SCOUT spots it, PRAETORIAN root-causes it |
| `taskforge/` | Python module + a failing test (casing mismatch) | WORKER fixes the unit test |
| `pipeline-utils/` | Half-wired ingestion plumbing with TODOs | WORKER finishes the wiring |

## Running the demo

```bash
npm run demo     # from the repo root; no Hermes, token or .env needed
```

Then open `http://localhost:5473`. With Docker instead:
`MAP_ROOT="$PWD/demo-workspace" docker compose up`.

CI runs the browser tests against this same folder. Nothing here contains
credentials, personal data or generated secrets.
