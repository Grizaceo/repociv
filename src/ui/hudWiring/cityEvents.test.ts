// ─── "Enviar misión a esta ciudad" must actually dispatch ────────────────────
// Regression: repociv:city-mission-request only primed the composer
// (placeholder + focus). The user still had to type and press Enter — and
// even then sendMessage resolved the city from the unit's own tile, not
// from the primed city, so "Misión para X" could silently go elsewhere.
// Now the request dispatches execute_agent to THAT city directly.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../commandBus.ts', () => ({
  sendCommand: vi.fn(async () => ({ ok: true, status: 'queued', commandId: 'cmd-1' })),
}));
vi.mock('../chat/modelSelector.ts', () => ({
  getSelectedConfig: vi.fn(() => ({ harness: 'auto', provider: '', model: '', profile: '' })),
}));
vi.mock('../../map.ts', () => ({
  addSelectedRepoPath: vi.fn(async () => {}),
  autoCityCoord: vi.fn(() => null),
  fetchScannedRepos: vi.fn(async () => []),
}));
vi.mock('../../externalAgents.ts', () => ({
  decodeRepoCityId: vi.fn((s: string) => s),
  findCityByRef: vi.fn(() => undefined),
}));
vi.mock('../../wonders/cityLookup.ts', () => ({
  findCityByWonderSelection: vi.fn(() => null),
  findNearbyCities: vi.fn(() => []),
}));
vi.mock('../hud.ts', () => ({ logEvent: vi.fn() }));
vi.mock('../notificationBanner.ts', () => ({ showNotification: vi.fn() }));
vi.mock('../mapEditor.ts', () => ({ startPlacingRepo: vi.fn() }));
vi.mock('../index.ts', () => ({ showUnitPanel: vi.fn() }));

import { sendCommand } from '../../commandBus.ts';
import { wireCityEvents } from './cityEvents.ts';

const listeners: Record<string, Array<(e: Event) => void>> = {};
let missionInput: { value: string; placeholder: string; focus: ReturnType<typeof vi.fn> };

const city = { id: 'repo-x', name: 'repo-x', repoPath: '/ws/repo-x', coord: { q: 1, r: 1 } };
const firstUnit = { id: 'MAIN', type: 'hero', coord: { q: 0, r: 0 }, state: 'idle' };

function wire(opts: { selectedUnit?: unknown } = {}) {
  const state = {
    world: { cities: [city], tiles: new Map() },
    selectedUnit: opts.selectedUnit ?? null,
    selectUnit: vi.fn(),
  };
  const renderer = { centerOn: vi.fn(), selectUnit: vi.fn(), onCitySelect: vi.fn() };
  wireCityEvents({
    renderer: renderer as never,
    state: state as never,
    enterLocalViewForCity: vi.fn(),
    getFirstUserUnit: vi.fn(() => firstUnit as never),
  });
  return { state, renderer };
}

const fireRequest = (detail: unknown) => {
  for (const fn of listeners['repociv:city-mission-request'] ?? []) {
    fn({ detail } as unknown as Event);
  }
};

beforeEach(() => {
  for (const k of Object.keys(listeners)) delete listeners[k];
  vi.clearAllMocks();
  missionInput = { value: '', placeholder: '', focus: vi.fn() };
  vi.stubGlobal('window', {
    addEventListener: vi.fn((type: string, fn: (e: Event) => void) => {
      (listeners[type] ??= []).push(fn);
    }),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal('document', {
    getElementById: vi.fn((id: string) => (id === 'mission-input' ? missionInput : null)),
  });
});

describe('repociv:city-mission-request — dispatch real', () => {
  it('despacha execute_agent a la ciudad del panel con misión por defecto', () => {
    wire();
    fireRequest({ cityId: 'repo-x' });

    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'execute_agent',
        target: 'repo-x',
        payload: expect.objectContaining({
          unit: 'MAIN',
          city: 'repo-x',
          repoPath: '/ws/repo-x',
          mission: 'Misión en repo-x',
        }),
      }),
    );
  });

  it('usa el texto del compositor si hay y lo limpia', () => {
    wire();
    missionInput.value = '  audita el parser  ';
    fireRequest({ cityId: 'repo-x' });

    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ mission: 'audita el parser' }),
      }),
    );
    expect(missionInput.value).toBe('');
  });

  it('prefiere la unidad seleccionada sobre la primera del board', () => {
    const sel = { id: 'SCOUT-1', type: 'scout', coord: { q: 2, r: 2 }, state: 'idle' };
    wire({ selectedUnit: sel });
    fireRequest({ cityId: 'repo-x' });

    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ unit: 'SCOUT-1', agentType: 'scout' }),
      }),
    );
  });

  it('sin unidades no envía nada', () => {
    const state = {
      world: { cities: [city], tiles: new Map() },
      selectedUnit: null,
      selectUnit: vi.fn(),
    };
    wireCityEvents({
      renderer: { centerOn: vi.fn(), selectUnit: vi.fn(), onCitySelect: vi.fn() } as never,
      state: state as never,
      enterLocalViewForCity: vi.fn(),
      getFirstUserUnit: vi.fn(() => undefined),
    });
    fireRequest({ cityId: 'repo-x' });

    expect(sendCommand).not.toHaveBeenCalled();
  });
});
