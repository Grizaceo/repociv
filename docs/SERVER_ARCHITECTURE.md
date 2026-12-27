# Arquitectura del servidor (bridge Python)

> Para quien llega al repo y quiere tocar el servidor sin preguntarle a nadie.
> Describe cómo arranca el bridge, por dónde pasa un pedido HTTP, dónde vive el
> estado compartido y en qué módulo buscar cada cosa. La referencia de
> endpoints está en [`API.md`](API.md).

## 1. Cómo arranca

```bash
python3 -m server.bridge        # lo que hacen scripts/dev-start.sh y remote-start.sh
```

1. `server/bridge.py` se carga como `__main__`. Su primera instrucción lo
   registra también como `server.bridge` en `sys.modules`, así que hay **una
   sola copia** del módulo y de su estado, se importe como se importe.
2. Al cargar, `bridge.py` lee la configuración del entorno (puertos, token,
   host, CORS), aplica la política de token (`_security.enforce_token_policy`)
   e inicializa los almacenes en disco (`init_bridge_state`).
3. La última línea llama a `main()`, que vive en `bridge_startup.py`: conecta el
   scheduler, recupera comandos colgados y tareas interrumpidas, levanta el
   WebSocket y el servidor HTTP, arranca los escáneres de fondo y el tracker
   de agentes externos, e instala el manejo de SIGTERM.

## 2. Por dónde pasa un pedido HTTP

```
ThreadingHTTPServer
  └─ BridgeHandler (bridge_handler.py)
       ├─ CORS, token (X-RepoCiv-Token), límite por IP, tamaño del cuerpo
       ├─ rutas exactas      → routes/registry.py  (GET_EXACT / POST_EXACT)
       │                          └─ handlers en routes/*.py
       ├─ GET /events (SSE)  → BridgeHandler._sse_stream
       ├─ rutas con prefijo  → bridge_get_routes.dispatch_get_prefix
       │                       bridge_post_routes.dispatch_post_prefix
       └─ nada coincide      → 404
```

Un handler de ruta tiene la forma `fn(ctx) -> (status, body)` (GET) o
`fn(body, ctx) -> (status, body)` (POST) y no sabe nada de HTTP. Los comandos
que llegan por HTTP o WebSocket entran por `bridge_commands._handle_command`
(política, aprobación, cola del scheduler) y se ejecutan en
`bridge_commands._dispatch_command` → `command_executors` → `agent_runner`.

### Agregar una ruta nueva

- **Sin parámetros en la ruta** (`/api/algo`): escribe el handler en el módulo
  de `server/routes/` que corresponda a su dominio y agrega la línea en `GET_EXACT` o `POST_EXACT` de
  `server/routes/registry.py`. No hay que tocar el handler HTTP.
- **Con parámetros** (`/api/algo/{id}/accion`): igual que arriba, y agrega el
  `if path.startswith(...)` en `bridge_get_routes.py` o `bridge_post_routes.py`.
  La función devuelve `True` cuando ya respondió.

## 3. Los módulos `bridge*`

| Módulo | Qué contiene |
|---|---|
| `bridge.py` | Configuración del entorno, estado compartido, fachadas usadas por otros módulos (misiones, fatiga, GPU, agent runner, MCP), y reexporta todo lo que se movió. Punto de arranque. |
| `bridge_startup.py` | `main()`: secuencia de arranque y apagado. |
| `bridge_handler.py` | `BridgeHandler`: seguridad del pedido, helpers de respuesta, SSE y despacho. |
| `bridge_get_routes.py` | Rutas GET con prefijo o parámetros. |
| `bridge_post_routes.py` | Rutas POST con prefijo o parámetros y el POST heredado en `/` (`unit_command`, `quest_add`, fatiga, áreas de descanso). |
| `bridge_commands.py` | Entrada del Command Bus: política, aprobaciones, scheduler, despacho a ejecutores. |
| `bridge_background.py` | Escáner periódico de procesos/LexO, recuperación de comandos colgados, latidos iniciales. |

### Regla del estado compartido

Lo que vive en `bridge.py` (token, puertos, `_es`, `_sched`,
`send_to_repociv`, los límites de tasa, `CONFIG_DIR`/`MISSIONS_FILE`, etc.)
se lee desde los otros módulos **en cada llamada** con `_b.NOMBRE`, donde
`_b` es `server.bridge`. Hay tres razones:

1. Las pruebas parchean `bridge.REPOCIV_TOKEN`, `bridge._es`,
   `bridge.send_to_repociv`, `bridge._sched`… y esos parches deben verse en
   todo el servidor.
2. `init_bridge_state()` reasigna `CONFIG_DIR` y `MISSIONS_FILE`; una copia
   hecha al importar quedaría vieja.
3. Hay una sola fuente de verdad: si algo es configurable o mutable, está en
   `bridge.py`.

Los módulos sin estado (stdlib, `policy`, `approval_store`,
`task_orchestrator`, `routes/*`…) se importan directo. Cada módulo
`bridge_*` importa `server.bridge` **al final del archivo**: así cualquiera
de ellos se puede importar primero sin error de import circular
(`server/test_bridge_layout.py` lo verifica).

## 4. Mapa del resto de `server/`

Agrupado por tema. El nombre del módulo suele bastar; su docstring dice el
resto.

- **Transporte y seguridad:** `sse_server`, `websocket_handler`, `_security`,
  `_env`, `_env_filter`, `identifiers`, `locks`, `atomic_io`, `state_paths`.
- **Rutas HTTP:** `routes/registry` (tablas), `routes/core`,
  `routes/external_agents`, `routes/pending`, `routes/providers`,
  `routes/graph_relations`, `routes/agent_connect`, `routes/health`,
  `routes/onboarding`, `routes/foreign`, `routes/graph`, `routes/tasks`,
  `routes/pending_work`, `routes/profile_registry`, `routes/roundtablet`,
  `routes/wonder_ops`.
- **Comandos, política y aprobaciones:** `command_schema`, `policy`,
  `policies_yaml`, `approval_store`, `approval_resolution`, `dispatch_ledger`,
  `command_executors`, `scheduler`, `rate_limiter`, `launch_trust`,
  `security_harness`, `repo_config`, `repociv_hooks`.
- **Ejecución de agentes:** `agent_runner` (entrada), `harness_runners`
  (Hermes, Claude Code, Cursor, OpenClaw, OpenCode, Codex), `agent_paths`,
  `cli_discovery`, `harness_output`, `hermes_request_payload`,
  `hermes_session_store`, `opencode_stream`, `claude_session_args`,
  `claude_sessions`, `herdr_runtime`, `herdr_launches`,
  `terminal_channel`, `container_runtime`, `process_control`,
  `runtime_adapters`, `mission_harness`, `subagent_tracker`, `subagent_risk`,
  `execution_identity`, `model_router`, `provider_registry`, `harness_registry`,
  `profile_identity`, `config_store`, `harness_cards_yaml_export`, `quest`.
- **Orquestación de tareas:** `task_orchestrator`, `step_executor`,
  `step_retry`, `task_recovery`, `checkpoint`, `run_state`, `recovery`,
  `validator`.
- **Agentes externos en el mapa:** `suvadu_tracker` (el rastreador y su API de
  módulo) con `suvadu_parse` (lectura de `suv`), `suvadu_places` (repo y ciudad
  de cada sesión), `suvadu_source` (fuentes de sesiones) y
  `suvadu_session_actions` (chat, reanudar y responder a pedido),
  `hermes_sessions`, `opencode_sessions`, `mcode_sessions`, `devin_sessions`,
  `agent_positions`, `agent_hook_client`, `agent_hook_install`,
  `agent_processes`, `process_scanner`, `session_liveness`, `session_reply`,
  `session_resume`, `live_session_chat`, `transcript_work`, `own_sessions`,
  `sessions`.
- **Almacenes y telemetría:** `event_store` (JSONL canónico),
  `rebuild_ledger`, `token_ledger`, `research_ledger`, `metrics`,
  `endpoint_usage`, `ui_telemetry`, `missions_store`, `fatigue_state`,
  `workspace_issue`, `workspace_state`, `repo_roots_state`, `build_identity`.
- **Trabajo pendiente y kanban:** `pending_tracker`, `pending_local`,
  `pending_work`, `kanban_reader`, `kanban_writer`, `hermes_status`.
- **Grafo y relaciones entre repos:** `graph_relations` (fachada),
  `graph_relations_base`, `graph_index`, `graph_scoring`, `graph_signals`,
  `signal_extractor`, `city_graph_adapter`, `foreign_relations`,
  `repo_profile`, `report_store`.
- **Directivas y contexto:** `directive_store`, `directive_learner`,
  `context_pack`, `tensor_context`, `capabilities`.
- **Maravillas:** `wonder_registry`, `wonder_launcher`.
- **MCP:** `mcp_server` (stdio; habla con el bridge por HTTP).

## 5. Pendiente conocido

- `bridge.py` todavía expone fachadas finas (`run_agent`, `_execute_streaming`,
  `get_unit_fatigue`…) porque otros módulos y pruebas las importan desde ahí.
  Moverlas exige cambiar esos importadores; no aporta orden por sí solo.
- `suvadu_tracker.py` reexporta los nombres de `suvadu_*` que usan las rutas y
  las pruebas. Los lectores de sesiones importan de `suvadu_parse` y
  `suvadu_places`, nunca del rastreador, para no formar ciclos. Para parchear
  una función movida en una prueba, hay que parchearla en su módulo (por
  ejemplo `suvadu_places._enclosing_git_repo`).
