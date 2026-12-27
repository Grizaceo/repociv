import { describe, expect, it } from 'vitest';
import type { RepoCivProfile } from '../agentProfile.ts';
import {
  BARE_HARNESS_PREFIX,
  bareHarnessProfile,
  buildAgentSessionCommand,
  buildHerdrLaunchCommand,
  profileForSelection,
  validateAgentSessionDraft,
} from './agentSessionStart.ts';

const hermesProfile: RepoCivProfile = {
  name: 'cobalt',
  display_name: 'Cobalt',
  harness: 'hermes',
  harness_ref: 'cobalt',
  provider: 'ollama-cloud',
  model: 'gpt-5.6-terra',
};

describe('agentSessionStart', () => {
  it('builds a herdr launch without filesystem paths', () => {
    expect(buildHerdrLaunchCommand({ kind: 'devin', cityId: 'city-a', mission: 'Hola' })).toEqual({
      type: 'herdr_launch',
      target: 'city-a',
      payload: { city: 'city-a', kind: 'devin', mission: 'Hola', unit: 'HERDR' },
      created_by: 'agent-session-wizard',
    });
  });
  it('creates the canonical execute_agent command without exposing a local path', () => {
    expect(
      buildAgentSessionCommand({
        unitId: 'COBALT-2',
        profile: hermesProfile,
        cityId: 'repociv',
        mission: 'Audita el flujo de sesión.',
      }),
    ).toEqual({
      type: 'execute_agent',
      target: 'repociv',
      payload: {
        unit: 'COBALT-2',
        city: 'repociv',
        mission: 'Audita el flujo de sesión.',
        agentType: 'hero',
        harness: 'hermes',
        provider: 'ollama-cloud',
        model: 'gpt-5.6-terra',
        profile: '~/.hermes/profiles/cobalt',
      },
      created_by: 'agent-session-wizard',
    });
  });

  it('maps CLI profiles to their on-map unit type while keeping the same contract', () => {
    const profile: RepoCivProfile = { name: 'reviewer', harness: 'claude' };
    expect(
      buildAgentSessionCommand({
        unitId: 'REVIEWER',
        profile,
        cityId: 'care-de-caca',
        mission: 'Revisa el PR actual.',
      }).payload,
    ).toMatchObject({
      unit: 'REVIEWER',
      city: 'care-de-caca',
      agentType: 'claude',
      harness: 'claude',
      profile: '',
    });
  });

  it.each([
    [{ ...hermesProfile, name: '' }, 'repociv', 'Misión', 'Elegí un perfil válido.'],
    [hermesProfile, '', 'Misión', 'Elegí una ciudad del mapa.'],
    [hermesProfile, 'repociv', '   ', 'Escribí la misión inicial.'],
  ] as const)('rejects an incomplete wizard draft', (profile, cityId, mission, message) => {
    expect(validateAgentSessionDraft({ profile, cityId, mission })).toBe(message);
  });

  it('builds a harness-only profile from the rail button, without a registry entry', () => {
    const bare = bareHarnessProfile('devin');
    expect(bare).toEqual({ name: 'devin', harness: 'devin', display_name: 'Devin' });
    // The unit id derives from the name, so the bridge's DEVIN bypass applies.
    expect(
      buildAgentSessionCommand({
        unitId: bare!.name.toUpperCase(),
        profile: bare!,
        cityId: 'repociv',
        mission: 'Responde ok.',
      }).payload,
    ).toMatchObject({ unit: 'DEVIN', harness: 'devin', profile: '', agentType: 'hero' });
    expect(bareHarnessProfile('gpt-99')).toBeUndefined();
  });

  it('resolves a select value to a registry profile or a harness session', () => {
    const bare = profileForSelection(`${BARE_HARNESS_PREFIX}claude`, [hermesProfile]);
    expect(bare).toMatchObject({ name: 'claude', harness: 'claude' });
    expect(profileForSelection('cobalt', [hermesProfile])).toBe(hermesProfile);
    expect(profileForSelection(`${BARE_HARNESS_PREFIX}gpt-99`, [hermesProfile])).toBeUndefined();
  });
});
