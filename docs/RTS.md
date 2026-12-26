# Capa RTS — atender muchos agentes a la vez

> Estado: en `main` desde 2026-12-26, a prueba en el uso diario (ver `docs/SCOPE.md`).

## Objetivo

Que alguien acostumbrado a RepoCiv pueda llevar mucho trabajo agéntico en
paralelo como un jugador de RTS lleva varios frentes: grupos de control para
saltar entre equipos, una cola de alertas que dice dónde mirar ahora, la cámara
que llega ahí con una tecla, y órdenes que salen a varios agentes de una vez.

La medida de éxito es una sola: **tiempo hasta atender una alerta** (mediana y
p90). Si con la capa RTS ese número no baja durante el dogfooding, la capa es
candidata a la próxima poda.

## Teclas

| Tecla | Acción |
|---|---|
| `Alt+Shift+1`–`9` | Guardar la selección actual (o el agente primario) como grupo |
| `Alt+1`–`9` | Seleccionar el grupo; dos veces en menos de 400 ms centra la cámara en él |
| `Shift+1`–`9` | Igual que `Alt+dígito` (alternativa donde el navegador usa `Alt+dígito`) |
| `L` | Ir a la alerta más nueva sin atender, seleccionar su agente y marcarla atendida |
| `Shift`+clic en agente | Sumar o quitar ese agente de la selección múltiple |
| `Ctrl`+arrastrar | Selección por recuadro: todos los agentes visibles dentro; con `Shift` además, suma a la selección |
| `Esc` | También suelta la selección múltiple |

Los dígitos sin modificador siguen siendo el dock de sesiones (`1`, `4`–`9`) y
`Ctrl+dígito` queda para el navegador. Las teclas RTS se evalúan después de las
guardas de diálogo, paleta y campo de texto, igual que el resto de los atajos.

## Piezas

| Archivo | Qué hace |
|---|---|
| `src/rts/controlGroups.ts` | Nueve grupos de ids, persistidos en `localStorage` (`repociv.rts.groups.v1`). Ignora miembros que ya no están en el mapa. |
| `src/rts/selection.ts` | Selección múltiple, al lado del agente primario de `GameState` (no lo reemplaza). |
| `src/rts/alertQueue.ts` | Clasificador evento → alerta y la cola. Solo eventos del bridge, nada inferido del silencio. Mide el tiempo de atención. |
| `src/rts/practice.ts`, `src/rts/practiceSession.ts` | Modo práctica: alertas falsas, puntaje y reloj. Sin DOM. |
| `src/rts/boxSelect.ts` | Qué agentes caen dentro del recuadro de `Ctrl`+arrastrar. |
| `src/rts/rtsController.ts` | Los verbos: teclas, grupos, salto a alerta, Shift+clic, órdenes en lote. Sin DOM. |
| `src/rts/hudModel.ts` | Datos para el HUD (filas de alertas, tarjetas por agente, textos en español). |
| `src/rts/rtsBinding.ts` | Punto único que llaman `hotkeys.ts` y el clic del canvas. |
| `src/ui/rtsWiring.ts` | Arma todo al arrancar: tap del bus, hooks del renderer, HUD. |
| `src/ui/rtsHud.ts` | DOM: `#rts-alerts`, `#rts-groups`, `#rts-selection`. |
| `src/bridgeMessageHandlers.ts` | `addBridgeEventTap()`: oyentes de solo lectura que ven cada evento después de su handler. |
| `src/minimapRenderer.ts` | `ping()`: anillos que se expanden donde ocurrió una alerta (3 s, máx. 12). |
| `src/unitRenderer.ts` | Anillo punteado para la selección múltiple y placa con el número de grupo (vista 2D). |

## Qué genera alerta

| Evento del bridge | Severidad | Dónde apunta |
|---|---|---|
| `waiting_approval` (salvo chat con auto-aprobación) | crítica | agente o ciudad del `target` |
| `subagent_proposed` con `approvalRequired` | crítica | agente padre |
| `mission_complete` fallida / exitosa | crítica / info | agente |
| `building_failed` / `building_complete` | aviso / info | ciudad |
| `subagent_complete` fallido | aviso | unidad efímera, si existe |
| `context_exhausted` | aviso | agente, o el hex del evento |
| `unit_sent_to_rest` | info | agente |

`approval_expired` borra la alerta de esa aprobación. Una alerta nueva con la
misma clave reemplaza a la anterior (por ejemplo, la misma misión).

Seleccionar un agente con clic, o desde su tarjeta, cuenta como atender sus
alertas: mirar al agente es atenderlo.

## Órdenes en lote

Con 2 o más agentes seleccionados aparece el HUD por agente y un campo
"Misión para todo el grupo". El primer Enter muestra a cuántos agentes va; el
segundo la envía. Cada agente recibe su propio `execute_agent` por
`POST /commands`, con `batchId`, `batchIndex` y `batchSize` en el payload y
`created_by: "rts_batch"`. La política del bridge decide por comando si espera
aprobación. La capa RTS no aprueba nada por su cuenta, pero sus órdenes son
`execute_agent`, igual que el chat: con **Auto-aprobar comandos de chat** activado en
Configuración (viene activado) la interfaz las aprueba sola. Desactívalo para
revisar cada orden del lote. Las sesiones externas y los
subagentes efímeros se omiten y se informan.

`Dormir` duerme localmente a los agentes propios seleccionados, igual que la
opción del menú contextual.

## Medición

`window.__repocivRts.attention()` en la consola devuelve `{ n, medianMs, p90Ms }`
de las últimas 100 alertas atendidas. El mismo número aparece al pie de la lista
de alertas. Medir unos días de uso normal y anotar la
mediana en `docs/DOGFOODING_NOTES.md`.

## Modo práctica

Para entrenar los atajos sin agentes reales ni gasto.

- Botón **Práctica** abajo a la izquierda (o `?practica=1` en la URL, o `__repocivRts.practice.start()` en la consola). Dura 90 s y se puede detener antes.
- Saca alertas falsas sobre los agentes que ya están en el mapa: aprobaciones, misiones fallidas, contexto agotado y misiones terminadas. Al principio cada ~6 s y al final cada ~2 s.
- Se atienden igual que las reales: `L`, clic en la alerta, seleccionar el agente o su grupo, recuadro con `Ctrl`.
- Al terminar muestra cuántas atendiste, las críticas y la mediana y p90 del tiempo de atención. Las misiones terminadas (info) no cuentan.
- Nada sale al bridge ni cambia el estado del juego: las alertas van solo a la cola RTS con clave `practice:` y se borran al terminar. La métrica real no las cuenta, y el envío en lote queda desactivado mientras dura la práctica.
- Botón **Atajos**: hoja con las teclas RTS; se abre sola al empezar una práctica.

## Hito 3: render incremental y lote de eventos

- **`src/rts/framePacer.ts`**: decide frame a frame si hay que dibujar. Marca sucio por cambio de cámara, entrada (mouse, rueda, teclado), cambio de estado del juego, unidades en movimiento, arrastres, pings vivos y vista local (que siempre dibuja). Con todo quieto baja a ~10 fps para que las animaciones ambientales sigan respirando.
- **Por defecto está en modo medición**: dibuja todos los frames como antes y solo cuenta los que habría saltado. Se activa con `?pacer=on` o `localStorage['repociv.pacer'] = 'on'`.
- **`src/rts/eventBatcher.ts`**: los eventos que llegan por WebSocket/SSE se juntan por frame. Los flujos de progreso (fatiga, progreso de edificio y subagente, tool calls, trabajo de unidad) conservan solo el más nuevo de cada unidad o edificio; los eventos discretos (aprobaciones, misiones, fallos) nunca se fusionan. Sin `requestAnimationFrame` (tests, SSR) despacha en el acto.
- En la consola: `__repocivRts.frames()` da frames dibujados, saltados y los que habría saltado; `__repocivRts.events()` da recibidos, despachados, fusionados y el lote más grande.

## Límites conocidos

- Los anillos y placas de grupo se dibujan en el mapa 2D. En el modo WebGL se
  ven el HUD, las alertas y los pings del minimapa, pero no los anillos.
- `Alt+dígito` cambia de pestaña en Firefox y Chrome en Linux. Por eso existe
  `Shift+dígito`. En una ventana de app (`chromium --app=...`) `Alt` funciona.
- La selección por recuadro usa `Ctrl`+arrastrar porque `Shift`+arrastrar ya es la directiva de área y arrastrar solo mueve la cámara. Toma el centro del hexágono de cada agente, no su posición exacta mientras camina.
- El pacer no conoce todas las animaciones ambientales (fuego, brillos, unidades trabajando): con `?pacer=on` se ven a ~10 fps cuando nada cambia. Por eso viene apagado hasta medirlo en uso real.
- Sin prueba en navegador real desde la nube (no había Chromium disponible); falta una pasada manual o e2e.
