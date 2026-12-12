// ─── RepoCiv — Configuración › Conexiones: CLIs agénticos ────────────────────
// Lets the user connect RepoCiv's MCP server to the agentic CLIs they use
// (Claude Code, Codex, Gemini CLI, opencode, Cursor, Copilot CLI) without a
// console. The bridge does the writing (server/agent_connect.py: backup first,
// never a duplicate entry); this section only shows state and sends the
// choice. Layout idea — one row per connection with its state and a single
// action, plus the list of actions an agent gets — is inspired by the settings
// of BuilderIO's agent-native (MIT); no code was taken from it.

import { bridgeUrl, bridgeHeaders } from '../bridgeEnv.ts';

export interface AgentClientRow {
  id: string;
  label: string;
  configPath: string;
  configExists: boolean;
  binary: string | null;
  detected: boolean;
  connected: boolean;
  upToDate: boolean;
  error: string | null;
  docs: string;
}

export interface McpToolInfo {
  name: string;
  mutates: boolean;
  description: string;
}

export interface AgentConnectState {
  clients: AgentClientRow[];
  launch: { python: string; script: string; env: Record<string, string> };
  tools: McpToolInfo[];
}

export type Tone = 'ok' | 'warn' | 'idle' | 'error';

/** What the row says, and which single action it offers. */
export function describeClient(row: AgentClientRow): {
  label: string;
  tone: Tone;
  action: 'connect' | 'disconnect' | null;
  actionLabel: string;
} {
  if (row.error) return { label: 'Config ilegible', tone: 'error', action: null, actionLabel: '' };
  if (row.connected && row.upToDate)
    return { label: 'Conectado', tone: 'ok', action: 'disconnect', actionLabel: 'Desconectar' };
  if (row.connected)
    return { label: 'Desactualizado', tone: 'warn', action: 'connect', actionLabel: 'Actualizar' };
  if (row.detected)
    return { label: 'Detectado', tone: 'idle', action: 'connect', actionLabel: 'Conectar' };
  return { label: 'No instalado', tone: 'idle', action: 'connect', actionLabel: 'Conectar igual' };
}

// Built with DOM APIs (no innerHTML interpolation): config paths and errors
// come from the user's disk, so the no-unsanitized gate applies.
type Doc = Pick<Document, 'createElement' | 'createTextNode'>;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Doc,
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function code(doc: Doc, text: string): HTMLElement {
  return el(doc, 'code', '', text);
}

function rowNode(doc: Doc, row: AgentClientRow): HTMLLIElement {
  const d = describeClient(row);
  const li = el(doc, 'li', `agent-conn-row agent-conn-row--${d.tone}`);
  li.dataset.clientRow = row.id;
  const dot = el(doc, 'span', 'agent-conn-dot');
  dot.setAttribute('aria-hidden', 'true');
  const main = el(doc, 'span', 'agent-conn-main');
  main.append(
    el(doc, 'span', 'agent-conn-name', row.label),
    el(doc, 'span', 'agent-conn-state', d.label),
  );
  const where = el(doc, 'span', 'agent-conn-path');
  if (row.binary) where.append(code(doc, row.binary), doc.createTextNode(' en PATH · '));
  where.append(code(doc, row.configPath));
  main.append(where);
  if (row.error) main.append(el(doc, 'span', 'agent-conn-err', row.error));
  li.append(dot, main);
  if (d.action) {
    const btn = el(
      doc,
      'button',
      `agent-conn-btn${d.action === 'disconnect' ? ' agent-conn-btn--quiet' : ''}`,
      d.actionLabel,
    );
    btn.type = 'button';
    btn.dataset.client = row.id;
    btn.dataset.action = d.action;
    li.append(btn);
  }
  return li;
}

function toolsNode(doc: Doc, tools: McpToolInfo[]): HTMLDetailsElement {
  const reads = tools.filter((t) => !t.mutates);
  const writes = tools.filter((t) => t.mutates);
  const list = (items: McpToolInfo[], cls: string) => {
    const ul = el(doc, 'ul', cls);
    for (const t of items) {
      const li = el(doc, 'li');
      li.title = t.description;
      li.append(code(doc, t.name));
      ul.append(li);
    }
    return ul;
  };
  const details = el(doc, 'details', 'agent-conn-tools');
  details.append(
    el(doc, 'summary', '', `Acciones que recibe un agente conectado (${tools.length})`),
    el(
      doc,
      'p',
      'setting-desc',
      `Leer (${reads.length}): estado, misiones, aprobaciones, eventos…`,
    ),
    list(reads, 'agent-conn-toollist'),
    el(
      doc,
      'p',
      'setting-desc',
      `Cambiar (${writes.length}): pasan por el token y, si son riesgosas, por tus aprobaciones.`,
    ),
    list(writes, 'agent-conn-toollist agent-conn-toollist--writes'),
  );
  return details;
}

/** Build the section's nodes. Pure apart from `doc`, so tests pass a fake one. */
export function buildAgentConnectNodes(doc: Doc, state: AgentConnectState): HTMLElement[] {
  const connected = state.clients.filter((c) => c.connected).length;
  const intro = el(
    doc,
    'p',
    'setting-desc',
    'Conecta RepoCiv a tu CLI agéntico para manejar el imperio desde la terminal. ' +
      (connected ? `${connected} conectado(s). ` : 'Ninguno conectado aún. ') +
      'Antes de escribir se guarda un respaldo .repociv-bak-… junto al archivo.',
  );
  const list = el(doc, 'ul', 'agent-conn-list');
  for (const row of state.clients) list.append(rowNode(doc, row));
  const msg = el(doc, 'p', 'agent-conn-msg');
  msg.setAttribute('role', 'status');
  msg.setAttribute('aria-live', 'polite');
  const cli = el(doc, 'p', 'setting-desc', 'Desde la consola: ');
  cli.append(code(doc, 'npm run connect -- --client codex'));
  return [intro, list, msg, toolsNode(doc, state.tools), cli];
}

/** Load state, render it into `host` and wire the buttons. `fetchImpl`/`doc` are injectable for tests. */
export async function mountAgentConnectSection(
  host: HTMLElement,
  fetchImpl: typeof fetch = fetch,
  doc: Doc = document,
): Promise<void> {
  host.replaceChildren(el(doc, 'p', 'setting-desc', 'Buscando CLIs agénticos…'));
  let state: AgentConnectState;
  try {
    const res = await fetchImpl(bridgeUrl('/api/agent-connect'), { headers: bridgeHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state = (await res.json()) as AgentConnectState;
  } catch {
    host.replaceChildren(
      el(doc, 'p', 'agent-conn-err', 'El bridge no responde: no se pueden ver las conexiones.'),
    );
    return;
  }
  host.replaceChildren(...buildAgentConnectNodes(doc, state));
  const msg = host.querySelector<HTMLElement>('.agent-conn-msg');

  host.querySelectorAll<HTMLButtonElement>('.agent-conn-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const client = btn.dataset.client ?? '';
      const action = btn.dataset.action ?? '';
      btn.disabled = true;
      let note: string;
      try {
        const res = await fetchImpl(bridgeUrl('/api/agent-connect'), {
          method: 'POST',
          headers: { ...bridgeHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ client, action }),
        });
        const body = (await res.json()) as {
          ok?: boolean;
          error?: string;
          backup?: string | null;
          changed?: boolean;
        };
        note = body.ok
          ? body.changed
            ? `Listo. ${body.backup ? `Respaldo: ${body.backup}` : 'Archivo creado.'} Reinicia el CLI para que lo vea.`
            : 'Ya estaba así; no se cambió nada.'
          : `No se pudo: ${body.error ?? `HTTP ${res.status}`}`;
      } catch {
        note = 'No se pudo hablar con el bridge.';
      }
      if (msg) msg.textContent = note;
      // Re-read the real state rather than trusting the click.
      await mountAgentConnectSection(host, fetchImpl, doc);
      const fresh = host.querySelector<HTMLElement>('.agent-conn-msg');
      if (fresh) fresh.textContent = note;
    });
  });
}
