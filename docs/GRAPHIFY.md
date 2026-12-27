# graphify en RepoCiv

[graphify](https://github.com/Graphify-Labs/graphify) arma un grafo consultable del
código. Claude Code lo usa para ubicar definiciones, llamadas e importaciones sin
recorrer archivos completos. Es opcional: sin el grafo, todo funciona igual.

## Instalar (una vez por equipo)

```bash
uv tool install graphifyy        # o: pipx install graphifyy
bash scripts/setup-graphify.sh
```

El script instala la skill y los hooks en `.claude/` y genera `graphify-out/`.
Ninguna de las dos carpetas se versiona. Los hooks solo recuerdan usar el grafo; no
bloquean lecturas ni búsquedas.

## Uso

```bash
graphify callers tileKey                 # quién llama a una función
graphify importers src/hex.ts            # qué archivos importan un módulo
graphify path "GameState" "Renderer" --undirected   # cómo se conectan dos piezas
graphify update .                        # actualizar después de cambiar código
```

`graphify-out/graph.html` abre el mapa en el navegador (carga una librería desde
unpkg.com) y `graphify-out/GRAPH_REPORT.md` resume piezas centrales y ciclos.

`graphify update .` analiza el código en local, sin LLM. La skill `/graphify` puede
además leer documentos e imágenes con el modelo del asistente, y eso sí consume cuota.

## Límites conocidos

- Las conexiones marcadas `INFERRED` son deducciones: confírmalas en el código.
- `graphify importers src/types.ts` mezcla resultados de Python, porque lo confunde
  con el módulo estándar `types` (visto en la versión 0.9.134).
- La sección `## graphify` de `CLAUDE.md` la escribe y actualiza el instalador: no la
  edites a mano, porque la reemplaza en cada instalación.

## Quitar

```bash
graphify uninstall --project
rm -rf graphify-out
```

El primer comando también borra la sección de `CLAUDE.md`, que sí está versionada.
