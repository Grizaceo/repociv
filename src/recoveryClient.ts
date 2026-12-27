// ─── RepoCiv — Recovery Client ─────────────────────────────────────────────────
// Lightweight TypeScript client for the bridge recovery endpoints.
// All calls return typed responses; network errors are surfaced as plain Error.

import { bridgeHeaders, bridgeUrl } from './bridgeEnv.ts';

// ─── Internal fetch helper ────────────────────────────────────────────────────
async function _post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(bridgeUrl(path), {
    method: 'POST',
    headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`[recoveryClient] POST ${path} → ${res.status} ${text}`);
  }
  return res.json() as Promise<T>;
}

// ─── Recovery plan types ──────────────────────────────────────────────────────
export interface RecoveryPlan {
  mode: string; // e.g. "copy_command", "tmux_attach", "view_logs"
  command?: string; // shell command to run (present for copy_command / tmux_attach)
  session?: string; // tmux session name (present for tmux_attach)
  notes?: string[]; // human-readable guidance
  harness_id: string;
  cwd?: string; // working directory for the command
}

/** POST /harnesses/:id/recovery-command
 *
 * Asks the bridge to build a recovery plan for a given harness.
 *
 * @param harnessId   — harness id from the registry
 * @param reason      — human-readable reason (shown in event timeline)
 * @param context     — optional failure context (command type, target, details)
 */
export async function requestRecoveryPlan(
  harnessId: string,
  reason: string,
  context: { command_type?: string; target?: string; details?: string } = {},
): Promise<RecoveryPlan> {
  return _post<RecoveryPlan>(`/harnesses/${encodeURIComponent(harnessId)}/recovery-command`, {
    reason,
    ...context,
  });
}
