// ─── Health poller: MCP indicator (plan C2) and GPU bar ──────────────────────
// Polls the bridge /health endpoint for its `mcp` liveness block and its GPU
// reading, so one request (and one nvidia-smi) feeds both HUD indicators. Kept independent of BridgeEvents.checkHealth() because that
// path short-circuits the HTTP fetch while the WebSocket is connected — the MCP
// indicator must stay fresh regardless of transport, so it owns its own cadence.
import { bridgeUrl, bridgeHeaders } from '../bridgeEnv.ts';
import { isPollRegistered, registerPoll, type PollUnregister } from './pollScheduler.ts';

const POLL_MS = 10_000;

interface Health {
  mcp?: { connected?: boolean; lastSeen?: number };
  gpu?: { vramUsed?: number; vramTotal?: number; temp?: number } | null;
}
type OnGpu = (gpu: NonNullable<Health['gpu']> | null) => void;

/**
 * MCP connectivity indicator (plan C2). "Connected" means the bridge saw a
 * request from the stdio MCP server within its liveness window — i.e. an
 * external client (Claude/Cursor/Codex) is currently driving RepoCiv through
 * the 42 MCP tools. Lives here (not hud.ts) so the poller stays free of hud.ts's
 * top-level `window` access and is testable in the node test environment.
 */
function setMcpStatus(connected: boolean, lastSeen?: number): void {
  const el = document.getElementById('mcp-status');
  if (!el) return;
  el.classList.toggle('mcp-online', connected);
  el.classList.toggle('mcp-offline', !connected);
  el.textContent = connected ? 'MCP ●' : 'MCP ○';
  if (connected) {
    const ago =
      typeof lastSeen === 'number' && lastSeen > 0
        ? ` · actividad hace ${Math.max(0, Math.round(Date.now() / 1000 - lastSeen))}s`
        : '';
    el.title = `MCP conectado — un cliente externo (Claude/Cursor/Codex) opera RepoCiv vía las 42 tools del servidor MCP${ago}.\nRecetas: docs/MCP.md`;
  } else {
    el.title =
      'MCP inactivo — ningún cliente MCP en los últimos 60s.\nConéctate desde Claude/Cursor/Codex: ver docs/MCP.md';
  }
}

/** One poll cycle. `fetchImpl` is injectable for tests. */
export async function pollMcpStatusOnce(
  fetchImpl: typeof fetch = fetch,
  onGpu?: OnGpu,
): Promise<void> {
  try {
    const res = await fetchImpl(bridgeUrl('/health'), { headers: bridgeHeaders() });
    if (!res.ok) {
      setMcpStatus(false);
      return;
    }
    const data = (await res.json()) as Health;
    setMcpStatus(Boolean(data.mcp?.connected), data.mcp?.lastSeen);
    onGpu?.(data.gpu ?? null);
  } catch {
    setMcpStatus(false);
  }
}

const POLL_ID = 'mcp-status';
let stopPoll: PollUnregister | null = null;

export function startMcpStatusPolling(onGpu: OnGpu): void {
  if (isPollRegistered(POLL_ID) || stopPoll) return;
  stopPoll = registerPoll(POLL_ID, () => void pollMcpStatusOnce(fetch, onGpu), POLL_MS);
}
