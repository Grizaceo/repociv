# RepoCiv — Dogfooding Notes

> Registro vivo de uso real de RepoCiv. Cada entrada es una sesión de uso, no un plan.
> Aprende más de lo que no funciona que de lo que sí.

---

## 2026-11-04

- Flujo probado: checklist del 2026-11-01, ítem 1 (click derecho mueve).
- Qué sí funciona: click derecho mueve unidades a casillas **sin** ciudad.
- Fricción encontrada: en casillas **con** ciudad el click derecho abría el
  menú contextual ("Inspeccionar…") en vez de mover — la orden de movimiento
  quedaba tragada por el menú.
- Decisión tomada (owner): el menú de ciudad solo se despliega cuando la
  unidad seleccionada **ya está parada** en esa ciudad; click derecho a una
  ciudad no alcanzada = orden de movimiento normal. El ítem "Enviar X aquí"
  del menú quedó obsoleto (la unidad ya está ahí) y se retiró; para mandar
  misión: mover → llegar → click derecho → menú.
- Fix: `src/renderer.ts` (gate `selectedHere` en el handler `contextmenu`) +
  `src/spatialDirectives.ts`; 3 tests nuevos en `src/renderer.test.ts`.
- Pendiente de re-verificación en la app viva antes de tachar el ítem 1.

### Ítem 2 — "Enviar misión" despacha, pero el agente ignora que RepoCiv existe

- Flujo probado: checklist del 2026-11-01, ítem 2 (misión real desde el menú).
- Qué sí funciona: la misión se despacha y el agente responde.
- Fricción encontrada: el agente responde **a ciegas** — no sabe que corre
  dentro de RepoCiv ni que el bridge está vivo (pidió "levantar el servidor"
  siendo que el bridge es quien lo lanzó), e inventa rutas/endpoints.
- Causa raíz: el `spatial_context_block` solo decía ciudad/cwd/raíz; nada del
  sistema que lo ejecuta. Y `REPOCIV_TOKEN` era redactado del env del
  adaptador, así que ni siquiera podía llamar a la API si lo intentaba.
- Fix: `server/agent_paths.py` — `repociv_runtime_block()` añade al prompt:
  qué es RepoCiv, que el bridge está vivo, su URL y GETs de lectura
  (`/api/repos`, `/api/pending-work`, …) + la regla de auth.
  `server/agent_runner.py` — `_agent_spawn_env()` conserva `REPOCIV_TOKEN`
  e inyecta `REPOCIV_BRIDGE_URL` en los 6 spawns de adaptadores (claude,
  codex, cursor, openclaw, opencode, hermes-cli). El resto de secretos sigue
  redactado.
- Pendiente de re-verificación en la app viva antes de tachar el ítem 2.

### Ítem 3 — el mapa solo mostraba repos de LexO-Alpha (muestra mala para bioma)

- Flujo probado: ítem 3 del checklist (bioma por actividad) — imposible de
  evaluar con una muestra de un solo corpus legal.
- Fricción encontrada: el mapa mostraba solo los ~40 repos de
  `lexo-alpha/_legal_repos`; el owner lleva días trabajando en `ACTIVE` y los
  labs, que no aparecían.
- Causa raíz, tres capas:
  1. `generateWorld` llamaba `/api/repos` (solo el root activo) aunque el
     bridge ya expone `/api/repos/all-roots` (unión de raíces registradas).
  2. `ACTIVE` era el root activo pero con **0 seleccionados**; la unión de
     selecciones la ganaban los 40 paths de LexO.
  3. Latente: `fetchScannedRepos`/`fetchSelectedRepos` casteaban el body
     `{repos: [...]}` a array — world-gen sobrevivía solo por el fallback.
- Fix código: `generateWorld` consume `/api/repos/all-roots`; unwrap
  `data.repos` (tolerante a array plano) en los 3 fetchers + mismo bug en
  `constructionPanel`; `City.rootPath` propagado desde el scan; el editor y
  el flujo "agregar repo" listan todas las raíces.
- Fix datos (bridge vivo): root `LABS` registrado (17 repos), `ACTIVE`
  seleccionado completo (62), selección de `demo-workspace` limpiada,
  `workspace/repos` (legacy, 6) queda fuera por decisión del owner; los 40 de
  LexO se conservan. Unión efectiva: **119 ciudades**.
- Naciones auto por raíz: `applyNationsToWorld` crea bajo demanda una nación
  por `rootPath` (id determinístico `nation-root-<hash>`, nombre del basename:
  ACTIVE / LABS / Legal Repos). Asignación manual siempre gana; borrar una
  auto-nación la suprime para siempre (`suppressedAutoRoots`). Ciudades
  fantasma/manuales sin `rootPath` quedan sin nación. Caveat alfa: "sin
  nación" por ciudad no es expresable — quitar la asignación re-activa la
  auto-nación de su raíz.
- Pendiente: re-verificar en la app viva que el bioma se lee distinto entre
  ACTIVE/LABS/LexO y tachar el ítem 3.

---

## 2026-11-01 — superficie a ejercer (setup de sesión)

> Preparación de la sesión (hecha por Devin, no es una entrada de uso):
> se mergeó `refactor/lean-shim` (6 commits) y `feat/mcp-kanban` (1 commit) a
> `feat/herdr-live-cli`; `scripts/check.sh` quedó verde y el e2e en 100/104
> (2 skips opt-in; el único fallo real era un spec desactualizado — el toggle
> de render vive en `F2`, no en `3`). El servicio `repociv.service` fue
> reiniciado y sirve este código. Pendiente de **tu** mirada:
>
> - [ ] **Click derecho mueve** unidad/ciudad en el mapa (`1be4bb2`).
> - [ ] **'Enviar misión' despacha de verdad** desde el menú contextual.
> - [ ] **Bioma por actividad**: el lenguaje/bioma de una ciudad cambia con
>   `lastCommitDays` (`c98dba7`) — ¿se nota y se entiende?
> - [ ] **kTokens por ciudad** en el HUD: producción desde el ledger (`2bdd569`).
> - [ ] **Hotkeys**: dígitos `1-9` ahora seleccionan slots del dock de sesiones;
>   el toggle 2D↔3D es `F2`. `Ctrl+C` nunca pisa un copy con selección.
> - [ ] **Editor de mapa `K` + pestaña Naciones** (de la pila unreleased).
> - [ ] **Ciudadela texture-v004**: mirada humana pendiente — revisar las 2
>   ventanas izquierdas tapadas en la vista 3D.
> - [ ] **MCP kanban** (`be22333`): tools `kanban_boards`/`kanban_board`/
>   `kanban_board_create` disponibles para Claude/Codex/Cursor por stdio.
>
> Anota abajo lo que encuentres.

---

## 2026-09-13

- Flujo probado: pasada de dogfooding/QA (Fase 4 del audit) sobre la app viva
  (bridge+vite en systemd, `127.0.0.1:5273`), post Fase 0-3, enfocada **solo** en
  las 4 cosas que el owner definió como core value. Manejada con Playwright real
  (eventos de teclado, no synthetic).
- **Qué funciona (las 4 cosas core están sanas):**
  1. **Barra de agentes:** `Ctrl+Q/E/Shift+W` spawnean MAIN/SCOUT/WORKER → aparecen
     como chips en el hero bar (0→3 verificado); no page errors.
  2. **Repos-como-ciudades:** 49 ciudades legibles con nombre (CARCOSA, CAPITAL,
     AGENTIC-LAB, docs, engme…).
  3. **Affordances espaciales:** el badge de conteo por ciudad funciona (se ve un
     "2" sobre el CAPITAL); `Space` cicla entre héroes idle (breadcrumb cambió
     WORKER→Main); el breadcrumb de selección refleja el contexto ("⬡ MAIN·idle·
     En espera de misión") → recall OK.
  4. **Chat Hermes end-to-end:** seleccionar unidad (click chip) → `Enter` abre el
     side-panel con `#chat-input` → mandar mensaje → `POST /bridge/commands`. El
     event store confirma el round-trip completo: `execute_agent` → `AgentOutputChunk`
     → `CommandCompleted result="hola"`. La UI muestra mi mensaje, la burbuja de
     MAIN, y un ticker "MAIN trabajando…".
- **Fricción encontrada (para uso diario):**
  - **[media-alta] Latencia del chat de MAIN ~55s** para responder "hola".
    `CommandStarted`→`CommandCompleted` = 55s: cada mensaje **cold-bootea una sesión
    de agente completa** (los AgentOutputChunk muestran preámbulo de identidad/misión
    + cwd + session_id antes del "hola"). Mitigado por el ticker "trabajando…", pero
    doloroso para chats rápidos. Es arquitectural (MAIN = agente pesado), no un bug.
    *Recomendación:* para quick-chats, un perfil/modelo más liviano (el selector
    Hermes/provider ya existe en el header del chat), o sesiones warm reusables.
  - **[baja] Naming de chips:** todo agente spawneado se rotula "Agente Principal N"
    sin importar el tipo (un SCOUT dice "SCOUT Agente Principal 2") — identidad confusa.
  - **[baja] Discoverability del chat:** hay que **seleccionar** una unidad (click en
    el chip) y *luego* `Enter`; durante la carga el hero bar muestra un placeholder
    "Desplegando el mapa…" que se puede cliquear por error. Una vez abierto, el empty
    state ("SILENCIO EN LA SALA DEL TRONO — escribe un decreto…") guía bien.
- Veredicto: **las 4 cosas core funcionan** tras Fase 0-3; la app está en condiciones
  de uso diario. La fricción #1 es la latencia del chat de MAIN (arquitectural). Nada
  bloqueante; ningún error de página en toda la pasada.

## 2026-05-28

- Flujo probado: sesión de evaluación de roadmap + corrida del loop de sanidad (check / lint / format / pytest / healthcheck / smoke-test) contra el sistema vivo en systemd.
- Qué sí aportó valor: el loop de scripts (`healthcheck.sh`, `smoke-test.sh`) detectó fricción real que la suite de tests no veía.
- Causa raíz común encontrada: `.env` ganó `REPOCIV_TOKEN` (commit `15533c2`), pero el endurecimiento de auth solo eximió `/health` y `/ready`. Todo lo demás quedó token-gated, y el tooling local que pega a endpoints gated no fue actualizado. Tres síntomas del mismo origen:
  1. `test_bridge_integration.py::test_events_endpoint_*` → 401 (los tests no mandaban token; `bridge.py` carga `.env` al importarse). **Arreglado**: helper `_auth_headers()` que manda token si existe. Local-only — CI no tiene `.env` (gitignored).
  2. `healthcheck.sh` → "/metrics no responde" (curl sin token → 401, reportaba DEGRADED falso). **Arreglado**: el script ahora manda `X-RepoCiv-Token` cuando hay token.
  3. `/metrics` quedó gated mientras `/health` y `/ready` no — inconsistencia: `/metrics` es el endpoint de monitoreo por excelencia. **Decidido (2026-06-23): mantener gated** (expone más info en modo remoto) + el monitor manda el token, que es lo que `healthcheck.sh` ya hace tras R2. Sin cambio de código.
- Bug `health: critical` falso por `errorRate: 1.0` — **Arreglado (2026-06-23):** `_compute_error_rate` (ventana por conteo de 50) ahora aplica un **piso de muestra** (`min_sample=5`): con menos de 5 comandos terminales devuelve `0.0` en vez de escalar sobre ruido. El caso original (2 fallas externas viejas — Codex token expirado, OpenRouter 401 — y sistema idle) ya no "cría lobos". Se descartaron la ventana temporal y el filtro de auth-externa como over-engineering para alpha single-user; quedan como opción si reaparece el síntoma con tráfico real.
- Estado de gates hoy: `npm run check` 407✓ + build OK · `npm run lint` 0/0 · `pytest` 621✓/1 skip (tras fix) · `npm run format:check` **falla en 64 archivos** → **CI de `main` está rojo** (paso `format:check` en `ci.yml:28`). Deuda "Fase 0 — decidir Prettier" nunca cerrada. Acción: un commit mecánico `npm run format` (delegable).
- Follow-up: (a) commit de Prettier para desbloquear CI; (b) decidir windowing de métricas; (c) actualizar §2 "Estado actual observado" del ROADMAP_IMPERIAL_WORKSHOP.md, que está desfasado (dice lint rojo 4 errores — ya está verde).

## 2026-05-07

- Flujo probado: sesión de alineación de docs post-auditoría
- Paneles usados: ninguno (trabajo en docs/tests)
- Qué sí aportó valor: el plan maestro corregido (docs/plans/) da dirección clara sin sobredocumentar
- Qué no aportó valor: el execplan tenía Outcomes duplicados y Progress desactualizado — confunde más que guía
- Fricción encontrada: el execplan quedó con contenido duplicado después de patches incrementales. Lección: reemplazar secciones completas, no parchear alrededor.
- Error o bug observado: HERMES_MODEL default inválido (minimax-m2.6 → hermes-agent)
- Decisión tomada: Milestones 2-5 del execplan quedan deferred hasta completar Lotes 1-8 del plan corregido
- Follow-up: continuar con Lote 3 (Validation Contract MVP)

## Update 2026-09-21 (auditoría de pendientes)

- Re-chequeo de las fricciones [baja]: el naming "Agente Principal N" sigue presente
  (`src/ui/panel.ts:29`, hero 'Agente Principal'); discoverability del chat y latencia
  MAIN sin cambios (arquitectural). Sin acción tomada — prioridad baja; quedan
  registradas aquí hasta que se decida el pruning de paneles (UX_IMPROVEMENT_PLAN /
  Task C2 del plan vigente).

## Update 2026-10-15 (Fase 3 — Latencia del chat MAIN)

- **Medición antes:** `CommandStarted` → `CommandCompleted` para `"hola"` en `MAIN`
  sobre `capital`: **37.45 s** hoy (51.97 s–89.05 s en `events.jsonl` histórico; ~55 s en
  la sesión del 2026-09-13).
- **Causas raíz identificadas en `server/agent_runner.py`:**
  1. `resolve_agent_working_dir("capital")` devolvía `None` (la capital es el propio
     checkout de RepoCiv y no figura en `selectedRepoPaths`), por lo que
     `_spatial_context_block` inyectaba `"NO resuelta: no existe .../capital"` y forzaba
     al agente a ejecutar tool calls (`ls`) antes de responder un saludo.
  2. `_run_hermes_streaming` anteponía `cd {working_dir}\n\n` al texto del usuario incluso
     en mensajes cortos conversacionales (pese a enviar ya `working_directory` en el JSON),
     disparando un turno adicional de tool-calling, y omitía `X-Hermes-Session-Key` +
     `model_options: {"reasoning_effort": "low"}` para chats rápidos, además de un
     `time.sleep(0.04)` artificial por cada 40 caracteres.
- **Medición después:** `CommandStarted` → `CommandCompleted` para `"hola"` en `MAIN`
  sobre `capital`: **9.99 s** (−73.3 % frente al baseline de 37.45 s; −81.8 % frente a
  los 55 s de dogfooding), manteniendo el mismo scheduler y ruta de ejecución.
