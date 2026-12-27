// ─── Agent-session launch contract ──────────────────────────────────────────
// F8 creates an *intentional* RepoCiv session through the existing command bus.
// This module stays DOM-free so the request contract is testable without a HUD.

import {
  nativeProfileFor,
  HARNESS_META,
  VALID_HARNESSES,
  type HarnessId,
  type RepoCivProfile,
} from '../agentProfile.ts';
import type { CommandDraft } from '../commandSchema.ts';
import type { Unit } from '../types.ts';

export interface AgentSessionDraft {
  profile: RepoCivProfile | null | undefined;
  cityId: string;
  mission: string;
}

export interface AgentSessionCommandInput extends AgentSessionDraft {
  unitId: string;
}

export type HerdrLaunchKind = 'claude' | 'codex' | 'devin' | 'hermes';
export interface HerdrLaunchDraft {
  kind: HerdrLaunchKind;
  cityId: string;
  mission: string;
}

export const HERDR_AGENT_LABELS: Record<HerdrLaunchKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  devin: 'Devin',
  hermes: 'Hermes',
};

export function buildHerdrLaunchCommand({ kind, cityId, mission }: HerdrLaunchDraft): CommandDraft {
  return {
    type: 'herdr_launch',
    target: cityId,
    payload: { city: cityId, kind, mission, unit: 'HERDR' },
    created_by: 'agent-session-wizard',
  };
}

/** A human-readable validation error, or null when the wizard can submit. */
export function validateAgentSessionDraft(draft: AgentSessionDraft): string | null {
  if (!draft.profile?.name.trim()) return 'Elegí un perfil válido.';
  if (!draft.cityId.trim()) return 'Elegí una ciudad del mapa.';
  if (!draft.mission.trim()) return 'Escribí la misión inicial.';
  return null;
}

/** Select value prefix for a harness-only session (no registry profile). */
export const BARE_HARNESS_PREFIX = '__harness__:';

/**
 * A session that runs one CLI as-is, with no registry profile.
 *
 * The spawn rail offers one button per harness, but `config.json` only holds
 * the profiles the operator created. Without this, clicking "Claude" would
 * silently fall back to whichever profile sorted first. The unit id comes from
 * the harness name, so the bridge's per-unit harness bypass (CLAUDE, CODEX,
 * DEVIN…) still routes the mission to the right CLI.
 */
export function bareHarnessProfile(harness: string): RepoCivProfile | undefined {
  if (!VALID_HARNESSES.includes(harness as HarnessId)) return undefined;
  const id = harness as HarnessId;
  return { name: id, harness: id, display_name: HARNESS_META[id].label };
}

/** Resolve a profile <select> value: a registry profile or a harness session. */
export function profileForSelection(
  value: string,
  profiles: RepoCivProfile[],
): RepoCivProfile | undefined {
  if (value.startsWith(BARE_HARNESS_PREFIX)) {
    return bareHarnessProfile(value.slice(BARE_HARNESS_PREFIX.length));
  }
  return profiles.find((profile) => profile.name === value);
}

/** Renderer-compatible type for a registered harness. */
function unitTypeForProfile(profile: RepoCivProfile): Unit['type'] {
  const types: Record<RepoCivProfile['harness'], Unit['type']> = {
    claude: 'claude',
    codex: 'codex',
    cursor: 'cursor',
    hermes: 'hero',
    openclaw: 'hero',
    opencode: 'hero',
    devin: 'hero',
  };
  return types[profile.harness];
}

/**
 * Canonical F1 backend contract. It deliberately carries a city id, not a
 * repoPath/cwd: the bridge resolves paths only from its selected RepoCiv roots.
 */
export function buildAgentSessionCommand(input: AgentSessionCommandInput): CommandDraft {
  const error = validateAgentSessionDraft(input);
  if (error) throw new Error(error);
  const profile = input.profile!;
  const cityId = input.cityId.trim();
  return {
    type: 'execute_agent',
    target: cityId,
    payload: {
      unit: input.unitId,
      city: cityId,
      mission: input.mission.trim(),
      agentType: unitTypeForProfile(profile),
      harness: profile.harness,
      provider: profile.provider ?? '',
      model: profile.model ?? '',
      profile: nativeProfileFor(profile),
    },
    created_by: 'agent-session-wizard',
  };
}
