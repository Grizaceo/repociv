# RepoCiv — Scope (alpha)

> **Una página. Esta es la regla.**
> Si una propuesta nueva no encaja con lo que dice este documento, no entra al
> trunk. Si entra al trunk igual, este documento queda desactualizado y deja
> de ser la fuente de verdad. Mantenerlo honesto es más importante que
> mantenerlo aspiracional.

---

## Qué es RepoCiv hoy

Un dashboard hexagonal estilo Civilization V que **un usuario alpha de un solo asiento**
corre localmente para coordinar sus propios agentes sobre los repos
en `~/.hermes/workspace/repos/`. Los agentes shipped (built-in) son WORKER
y SCOUT; el resto se enrutan por harness (OPENCLAW, CLAUDE, CODEX, CURSOR)
o se registran como perfil personal del usuario. Los agentes que ya corren en
paneles de **herdr** son ciudadanos de primera clase: la ventana de agente los
muestra con su crónica en vivo y su CLI real (terminal `observe` + input por
socket), y `herdr_launch` crea workspaces y agentes herdr desde el bus de
comandos con las políticas de aprobación normales. Lo medido sobre el protocolo
de herdr vive en `docs/HERDR_LIVE_CLI.md`.

Por debajo del juego hay un Agent OS real (Tensor Context, Security Harness
3-capas, task orchestrator con validation contracts y rol validator
independiente, container runtime). World Model, SICA y Swarm Engine fueron
retirados por las podas (2026-08-10 y 2026-09-13, ver §Roadmap de poda). El
routing de modelo (estilo FrugalGPT) no se retiró: `server/model_router.py`
calcula y registra un tier y una cadena de fallback por paso, y
`server/step_retry.py` escala la cadena en los reintentos. El modelo elegido
**todavía no se impone en el límite del runner** (`step_executor` no lo pasa a
`agent_runner.run_agent`) ni el router recibe el texto de la misión: hoy es
cálculo y telemetría, no enforcement. La razón de mantener
infraestructura "industrial"
siendo un solo usuario es **deliberada**: el alpha-test sirve precisamente
para descubrir cuáles de esas capas aportan valor real y cuáles se
destilan o se borran después.

Versión: **v2.4 — 2026-12-27: se consolidan en `main` herdr y la capa RTS.
v2.3 — 2026-12-26: entran a `main` la capa RTS y las conexiones a CLIs.
2026-10-31: herdr entra al scope como runtime de CLIs en vivo (ventana de
agente, crónicas, `herdr_launch`) y se retira claude-live; sin cambios de
alcance nuevo. v2.2.2 — 2026-10-25: aclara que el routing de modelo se calcula
pero no se impone en el runner; sin cambios de alcance. v2.2.1 — 2026-10-24:
corrección factual (el routing sigue activo). v2.2 — 2026-09-21: reconciliada
con el código (poda auditada). Congelada en scope salvo lo autorizado abajo.**

---

## Definición de "done" para esta etapa

> **Done = funciona para el workflow diario del usuario alpha y se siente
> mejor que no usarlo. NO = paridad feature-by-feature con AgentCraft o
> con cualquier otro producto.**

Métricas concretas para considerar el alpha "exitoso":

- El usuario alpha abre RepoCiv ≥ 5 días por semana de forma espontánea (sin recordatorio).
- Al menos 3 de los 11 paneles de UI (tras la poda de 2026-08-10) se invocan
  habitualmente. Los que no, son candidatos a la próxima ronda de poda (ver
  §"Roadmap de poda" abajo).
- El bridge se mantiene corriendo como systemd unit por ≥ 7 días sin
  intervención manual.
- La telemetría de inferencia (`inference_telemetry`) muestra coste/latencia
  por paso en el runtime activo.

---

## Lo que **sí** está en scope ahora

- Mejorar lo que **ya** se usa (renderer, hex grid, fatiga, priority matrix,
  task orchestrator, security harness, container runtime).
- **Fatiga XCOM (2026-08-10):** la fatiga ahora se deriva de **tokens
  consumidos por agente** (`token_ledger.get_agent_fatigue`, ventana 1h,
  max 200k tokens) en vez de un estado manual que nadie alimentaba. El
  scheduler prioriza agentes frescos (multiplicador 0.3–1.0, peso 15).
  Un `unit_fatigue_delta` manual explícito sigue teniendo prioridad.
- Cerrar bugs y deudas técnicas que aparezcan durante el dogfooding.
- Mejoras visuales menores (assets, animaciones, tooltips) que hagan el
  alpha-test más placentero — pero sin reescribir capas grandes.
- **F1 — sesiones activas y arranque guiado (autorizada por owner):** consolidar
  los puntos de entrada ya duplicados en un único dock de sesiones del HUD y
  en F8. No introduce un segundo scheduler ni una ruta de ejecución nueva.
  - El dock lista unidades propias persistentes y sesiones externas activas;
    una selección propia conserva el panel de unidad y una externa abre F8 en
    modo solo lectura. Los datos externos tienen un único store/poll compartido
    entre el dock y F8.
  - F8 agrega **Nueva sesión**. El wizard exige: perfil registrado, ciudad ya
    presente en el mapa y una misión no vacía. La ciudad aporta solo su `cityId`:
    el navegador no envía ni persiste rutas locales.
  - **Contrato backend canónico:** el submit es `POST /commands` con
    `type: "execute_agent"`, `target` y `payload.city` iguales al `cityId`,
    y `payload` `{unit, mission, agentType, harness, provider, model, profile}`.
    El bridge valida/política/encola el comando y responde el `commandId`; el
    frontend crea la unidad visual solo después de una respuesta `ok`, y el
    estado final llega por los eventos existentes `mission_*` y `unit_*`.
  - El unit id es generado por el cliente y deriva del nombre de perfil; el
    bridge resuelve la configuración registrada por su base. No se puede usar
    el wizard para ejecutar una sesión externa ni para inventar una ciudad.
  - **Chat de sesiones externas (V1):** cada fila publica una capability
    `liveChat`. Una sesión viva solo habilita el compositor cuando esa
    capability es `available`, y envía por
    `POST /api/external-agents/{sessionId}/chat`; `probe_required` y
    `unavailable` quedan deshabilitadas con una explicación breve. Una sesión
    quieta conserva `POST .../reply`. Un resultado `accepted` o `completed`
    limpia el draft y refresca el transcript mediante el polling existente.
    La UI bloquea envíos duplicados mientras la solicitud está pendiente,
    conserva el error upstream y no reintenta automáticamente.
  - Con la ventana de agente abierta, las pestañas Unidad/Manuscritos/Archivos
    describen al agente y a la ciudad de su repo; si el repo no está en el
    mapa se muestra la Capital y se ofrece agregarlo (automático cerca de su
    nación o de la Capital, o eligiendo casilla en el editor de mapa).
  - **Canal proceso-owned de Claude Code (Fase 5): retirado** en la limpieza
    de 2026-10-31 (`/api/claude-live/*` quedó sin cliente una vez que herdr
    cubre lanzar y dirigir agentes reales; ver `docs/HERDR_LIVE_CLI.md`).
    Una sesión de terminal del usuario en herdr es observable y direccionable
    por su socket (`pane.send_text`/`send_input`), con confirmación por
    `state_change_seq`; nunca se reanuda con un segundo proceso.
- **Los DOS renderers son trunk oficial.** El WebGL/Three.js (`webgl`) es el modo
  por defecto (decisión del owner, 2026-06-20) y el Canvas 2D (`flat`) queda a
  una tecla (`2`/`3`) o por `?renderer=flat`; sin GPU arranca en 2D. Decisión del owner (2026-06): lo oficial no
  es "2D o 3D" sino **poder alternar entre ambos sin fricción**. El invariante
  de switching está cubierto por un test no-GPU (`src/three/renderMode.test.ts`,
  máquina de estados de persistencia/migración) y por el e2e informativo
  `e2e/render-mode-parity.spec.ts` (boot real, requiere GPU). Three.js carga
  lazy: nunca entra al bundle eager del modo 2D (chunk `vendor-three`).
- **Capa RTS (integrada a `main` el 2026-12-26 por decisión del owner):** grupos
  de control, cola de alertas leída del bus de eventos, salto de cámara a la
  última alerta, pings en el minimapa, selección múltiple, órdenes en lote por
  el flujo de aprobaciones existente y HUD por agente. Se integró **antes** de
  tener la medición de dogfooding que se había puesto como condición: el tiempo
  de atención (`__repocivRts.attention()`) sigue siendo la medida que decide si
  se queda en la próxima poda. Detalle en `docs/RTS.md`.
- **Conectar CLIs agénticos desde Configuración** (Claude Code, Codex, Gemini
  CLI, opencode, Cursor, Copilot CLI): escribe la entrada MCP de RepoCiv en la
  configuración de cada CLI, con respaldo. Detalle en `docs/MCP.md`.
- Documentar lo que se aprende del uso real en `docs/archive/implementation_plan.md`
  o en un futuro `docs/DOGFOODING_NOTES.md`.

## Lo que **sí pero en branch paralela** (no toca trunk)

> Branch paralela = no afecta el alpha-test diario. Se mergea solo cuando
> está estable Y aporta valor demostrado.

> **Nota (2026-06):** `feat/3d-renderer` ya **no** es branch paralela — el
> render 3D se integró a `main` y es oficial (ver arriba). El Canvas 2D dejó
> de ser el único canónico; ahora la regla es paridad de switching, no
> "2D-only hasta paridad funcional".

- **`feat/multi-device-mobile`** — el celular como segundo cliente vía
  PWA o app liviana. Útil porque el usuario alpha va a probar desde el
  teléfono, así que tiene sentido empezar a probar el contacto entre
  devices. Empieza por: serve-over-Tailscale + un cliente móvil
  mínimo (read-only) que se conecte al bridge local.
- **`feat/eventos-binarios`** o cualquier optimización de transporte
  que no sea bloqueante para el flujo diario.

## Lo que **no** está en scope (mover a v3.0 o no hacer)

Listado heredado del `implementation_plan.md` §10 + ajustes de esta etapa:

- ❌ Multi-tenant / multi-usuario (más de un usuario operando el mismo dashboard)
- ❌ Alliance Hall / multiplayer en tiempo real
- ❌ Race skins / achievements / sistema de logros
- ❌ Voice input / TTS
- ❌ Mesh networking P2P (`AUDIT_DELTA_ADDENDUM.md` §B)
- ❌ eBPF / Linux Landlock / LD_PRELOAD (`AUDIT_DELTA_ADDENDUM.md` §A) —
  excelentes para producción multi-tenant, sobredimensionados para single-user
- ❌ Economic Survival Model con créditos por agente (`AUDIT_DELTA_ADDENDUM.md` §C)
- ❌ SICA con apply automático (queda dormido, accesible solo por GET)
- ❌ Cualquier feature nueva que no responda a un dolor observado durante el
  dogfooding

---

## Roadmap de poda (post-dogfooding)

Tras 4-8 semanas de uso real, ejecutar este audit:

1. **Telemetría de paneles** — registrar qué hotkeys se usan y cuáles paneles
   se abren. Cualquier panel con 0 invocaciones en 4 semanas → candidato a borrar.
   *Implementado (plan A2/D3):* `src/ui/analytics.ts` registra `trackPanelOpen` /
   `trackHotkey`; `getPanelUsageReport()` (sobre la lista canónica `KNOWN_PANELS`)
   ordena de menos a más usado y se muestra en la **Ficha de la Capital →
   "candidatos a poda (0 = nunca abierto)"**.

   **Poda ejecutada (2026-08-10):** se eliminaron **Replay, Observability,
   Timeline, Quest Board y Gran Libro (Ledger)** — paneles sin tráfico de
   endpoint en la telemetría real (`~/.repociv/endpoint_usage.json`) y en la
   lista de sospechosos original. **Recovery se conservó**: no es un panel
   toggle sino contextual (se abre desde Harness y desde fallos de comando
   para generar planes de recuperación). `KNOWN_PANELS` quedó en 11 entradas.
   La telemetría de paneles sigue activa para la próxima ronda de poda.

2. **Telemetría de endpoints del bridge** — qué rutas se llaman desde el
   frontend. Endpoints muertos → borrar.

3. **Audit de módulos del backend** — evaluados 2026-09-13:
   - `self_improve.py` (SICA) y `swarm_engine.py` → **retirados** (0 tráfico:
     `/improve/proposals` 1 llamada histórica; el debate swarm ~nunca activado).
   - `tensor_context.py` → **conservado**: es load-bearing (arma el contexto de
     cada misión de agente en `step_executor`), pese a estar en esta lista.
   - `world_model.py` → ya no existía; `frugal_router.py` nunca existió como
     módulo: el routing de modelo vive en `model_router.py` y sigue activo.
   Metodología: si la telemetría no muestra impacto medible, se mueve a
   `experimental/` o se borra.

El objetivo de la poda **no** es achicar por achicar — es bajar la
superficie de mantenimiento a lo que efectivamente se usa.

---

## Política de release

- **Mientras alpha:** no hay tags, no hay release notes, todo va a `main`.
- **Cuando el usuario alpha lo use diario y prefiera RepoCiv a no
  usarlo:** se hace `v0.2.0 alpha` y se publica el repo. Antes no.
- **Multi-device decente:** condición necesaria para considerar `v1.0`.
- **Multi-usuario:** explícitamente fuera de cualquier roadmap por ahora.

---

## Para volver a este documento

- ¿Estoy a punto de empezar una feature grande? → re-leer este SCOPE.
- ¿Acabo de aceptar un PR/cambio que rompe el SCOPE? → actualizar este
  SCOPE inmediatamente. No vivir en la mentira.
- ¿El SCOPE empieza a sentirse aspiracional y desfasado del código? → el
  problema no es el código, es que el SCOPE necesita revisión honesta.
- ¿Acabo de usar RepoCiv y encontré fricción o valor? → registrar en
  `docs/DOGFOODING_NOTES.md`. El aprendizaje de uso real alimenta este SCOPE.
- **Único documento vigente de alcance y pendientes:** este `docs/SCOPE.md` (junto
  con `docs/DOGFOODING_NOTES.md` para observaciones de uso). Los documentos
  históricos (`TODOS-2026-05.md`, `ROADMAP.md`, `ROADMAP_IMPERIAL_WORKSHOP.md`,
  `PENDING_WORK.md`) están archivados en `docs/archive/`.
