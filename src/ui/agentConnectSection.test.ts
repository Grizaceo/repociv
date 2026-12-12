import { describe, it, expect } from 'vitest';
import {
  describeClient,
  buildAgentConnectNodes,
  mountAgentConnectSection,
  type AgentClientRow,
  type AgentConnectState,
} from './agentConnectSection.ts';

const row = (over: Partial<AgentClientRow> = {}): AgentClientRow => ({
  id: 'codex',
  label: 'Codex CLI',
  configPath: '/home/u/.codex/config.toml',
  configExists: false,
  binary: null,
  detected: false,
  connected: false,
  upToDate: false,
  error: null,
  docs: 'https://example.invalid',
  ...over,
});

const state = (clients: AgentClientRow[]): AgentConnectState => ({
  clients,
  launch: { python: '/v/bin/python', script: '/r/server/mcp_server.py', env: {} },
  tools: [
    { name: 'agents_health', mutates: false, description: 'Health' },
    { name: 'command_submit', mutates: true, description: 'Envía <b>' },
  ],
});

describe('describeClient', () => {
  it('maps every state to one label and at most one action', () => {
    expect(describeClient(row({ connected: true, upToDate: true }))).toMatchObject({
      label: 'Conectado',
      tone: 'ok',
      action: 'disconnect',
    });
    expect(describeClient(row({ connected: true, upToDate: false }))).toMatchObject({
      label: 'Desactualizado',
      action: 'connect',
      actionLabel: 'Actualizar',
    });
    expect(describeClient(row({ detected: true }))).toMatchObject({
      label: 'Detectado',
      action: 'connect',
      actionLabel: 'Conectar',
    });
    expect(describeClient(row())).toMatchObject({ label: 'No instalado', action: 'connect' });
    // An unreadable config offers no button: the bridge would refuse anyway.
    expect(describeClient(row({ error: 'no es JSON', connected: true }))).toMatchObject({
      tone: 'error',
      action: null,
    });
  });
});

// ─── Minimal DOM: just what the section touches (vitest runs in node) ─────────
type Handler = () => Promise<void> | void;
class FakeEl {
  className = '';
  type = '';
  title = '';
  disabled = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: (FakeEl | string)[] = [];
  handlers: Handler[] = [];
  private ownText = '';
  constructor(public tag: string) {}
  set textContent(v: string) {
    this.ownText = v;
    this.children = [];
  }
  get textContent(): string {
    return (
      this.ownText + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('')
    );
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  append(...nodes: (FakeEl | string)[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: (FakeEl | string)[]) {
    this.ownText = '';
    this.children = [...nodes];
  }
  addEventListener(_t: string, h: Handler) {
    this.handlers.push(h);
  }
  async click() {
    for (const h of this.handlers) await h();
  }
  all(): FakeEl[] {
    const out: FakeEl[] = [];
    for (const c of this.children) if (typeof c !== 'string') out.push(c, ...c.all());
    return out;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const cls = sel.replace(/^\./, '');
    return this.all().filter((e) => e.className.split(' ').includes(cls));
  }
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}
const fakeDoc = {
  createElement: (tag: string) => new FakeEl(tag),
  createTextNode: (text: string) => text,
} as unknown as Document;
const asHost = (e: FakeEl) => e as unknown as HTMLElement;
const buttons = (host: FakeEl) => host.querySelectorAll('.agent-conn-btn');

describe('buildAgentConnectNodes', () => {
  it('builds one row per client with the right button, and keeps text as text', () => {
    const host = new FakeEl('div');
    host.append(
      ...(buildAgentConnectNodes(
        fakeDoc,
        state([
          row({ id: 'codex', connected: true, upToDate: true, binary: 'codex' }),
          row({ id: 'gemini', label: 'Gemini <CLI>', detected: true }),
        ]),
      ) as unknown as FakeEl[]),
    );
    const rows = host.querySelectorAll('.agent-conn-row');
    expect(rows.map((r) => r.dataset.clientRow)).toEqual(['codex', 'gemini']);
    expect(buttons(host).map((b) => [b.dataset.client, b.dataset.action])).toEqual([
      ['codex', 'disconnect'],
      ['gemini', 'connect'],
    ]);
    // Text goes in through textContent, never parsed as markup.
    expect(host.querySelectorAll('.agent-conn-name')[1]!.textContent).toBe('Gemini <CLI>');
    expect(host.textContent).toContain('1 conectado(s)');
    expect(host.textContent).toContain('Acciones que recibe un agente conectado (2)');
    const write = host.querySelector('.agent-conn-toollist--writes')!.children[0] as FakeEl;
    expect(write.title).toBe('Envía <b>');
    expect(rows[0]!.textContent).toContain('codex en PATH');
  });

  it('says when nothing is connected', () => {
    const host = new FakeEl('div');
    host.append(...(buildAgentConnectNodes(fakeDoc, state([row()])) as unknown as FakeEl[]));
    expect(host.textContent).toContain('Ninguno conectado aún.');
  });
});

function fakeBridge(initial: AgentConnectState) {
  let current = initial;
  const posts: unknown[] = [];
  const impl = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { client: string; action: string };
      posts.push(body);
      current = state(
        current.clients.map((c) =>
          c.id === body.client
            ? { ...c, connected: body.action === 'connect', upToDate: body.action === 'connect' }
            : c,
        ),
      );
      return new Response(
        JSON.stringify({ ok: true, changed: true, backup: '/h/.codex/config.toml.repociv-bak-1' }),
      );
    }
    return new Response(JSON.stringify(current));
  }) as typeof fetch;
  return { impl, posts };
}

describe('mountAgentConnectSection', () => {
  it('posts the choice, then re-reads the real state and keeps the message', async () => {
    const host = new FakeEl('div');
    const bridge = fakeBridge(state([row({ id: 'codex', detected: true })]));
    await mountAgentConnectSection(asHost(host), bridge.impl, fakeDoc);
    expect(buttons(host).map((b) => b.dataset.action)).toEqual(['connect']);

    await buttons(host)[0]!.click();
    expect(bridge.posts).toEqual([{ client: 'codex', action: 'connect' }]);
    // The re-render comes from the bridge's answer, not from the click.
    expect(buttons(host).map((b) => b.dataset.action)).toEqual(['disconnect']);
    expect(host.querySelector('.agent-conn-msg')!.textContent).toContain(
      'Respaldo: /h/.codex/config.toml.repociv-bak-1',
    );
  });

  it('shows a clear error when the bridge is down', async () => {
    const host = new FakeEl('div');
    const down = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    await mountAgentConnectSection(asHost(host), down, fakeDoc);
    expect(host.textContent).toContain('El bridge no responde');
    expect(buttons(host)).toHaveLength(0);
  });

  it('reports a refusal from the bridge', async () => {
    const host = new FakeEl('div');
    let calls = 0;
    const impl = (async (_u: string, init?: RequestInit) => {
      calls++;
      if (init?.method === 'POST')
        return new Response(JSON.stringify({ ok: false, error: 'no es JSON válido' }), {
          status: 409,
        });
      return new Response(JSON.stringify(state([row({ detected: true })])));
    }) as typeof fetch;
    await mountAgentConnectSection(asHost(host), impl, fakeDoc);
    await buttons(host)[0]!.click();
    expect(host.querySelector('.agent-conn-msg')!.textContent).toBe(
      'No se pudo: no es JSON válido',
    );
    expect(calls).toBe(3); // load, post, re-load
  });
});
