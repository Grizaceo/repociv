// ─── RepoCiv — RTS layer wiring ──────────────────────────────────────────────
// Builds the RTS singletons (control groups, multi-selection, alert queue),
// taps the bridge event bus for alerts, hooks the renderer (Shift+click,
// selection rings, group badges, minimap pings) and mounts the HUD.
//
// hotkeys.ts asks rtsHandleKey() (rts/rtsBinding.ts) first, after its modal and
// text-field guards, so the RTS keys never fire under a dialog or while typing.

import type { GameState } from '../game.ts';
import type { Renderer } from '../renderer.ts';
import type { Unit } from '../types.ts';
import { addBridgeEventTap } from '../bridgeMessageHandlers.ts';
import { sendCommand } from '../commandBus.ts';
import { ControlGroups, type GroupStorage } from '../rts/controlGroups.ts';
import { MultiSelection } from '../rts/selection.ts';
import { AlertQueue, alertFromEvent, resolvedKeyFromEvent } from '../rts/alertQueue.ts';
import { RtsController } from '../rts/rtsController.ts';
import { setRtsController } from '../rts/rtsBinding.ts';
import { SEVERITY_COLOR } from '../rts/hudModel.ts';
import { findCityByRef } from '../externalAgents.ts';
import { logEvent } from './hud.ts';
import { mountRtsHud } from './rtsHud.ts';
import { trackHotkey } from './analytics.ts';
import type { BatcherStats } from '../rts/eventBatcher.ts';
import { PracticeSession } from '../rts/practiceSession.ts';

function safeStorage(): GroupStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function bindRts(
  state: GameState,
  renderer: Renderer,
  selectPrimary: (unit: Unit) => void,
  batcherStats?: () => BatcherStats,
): RtsController {
  const groups = new ControlGroups(safeStorage());
  const selection = new MultiSelection();
  const alerts = new AlertQueue();

  const cityById = (id: string | undefined) =>
    id ? state.world.cities.find((c) => c.id === id) : undefined;

  const rts = new RtsController(groups, selection, alerts, {
    getUnit: (id) => state.getUnit(id),
    selectedUnitId: () => state.selectedUnit?.id ?? null,
    selectPrimary,
    focus: (coord) => renderer.focusOnCoord(coord),
    flash: (coord) => renderer.flashIdleHighlight(coord),
    log: (msg, level) => logEvent(msg, level),
    isMacroView: () => state.viewMode !== 'local',
    cityOf: (unit) => {
      const city = cityById(unit.cityId);
      return city ? { id: city.id, name: city.name, repoPath: city.repoPath } : null;
    },
    setUnitState: (id, s) => state.setUnitState(id, s),
    now: () => Date.now(),
  });
  setRtsController(rts, trackHotkey);

  addBridgeEventTap((evt, ctx) => {
    const resolvedKey = resolvedKeyFromEvent(evt);
    if (resolvedKey) {
      alerts.resolve(resolvedKey);
      return;
    }
    const draft = alertFromEvent(evt, {
      unitCoord: (id) => state.getUnit(id)?.coord ?? null,
      cityCoord: (ref) => findCityByRef(state.world.cities, ref)?.coord ?? null,
      autoApproveChat: !!ctx.cfg.trust.autoApproveChat,
    });
    if (!draft) return;
    const alert = alerts.push(draft);
    if (alert.coord) renderer.pingMinimap(alert.coord, SEVERITY_COLOR[alert.severity]);
  });

  renderer.onUnitShiftClick = (unit) => rts.shiftClick(unit);
  renderer.onUnitsBoxSelected = (ids, additive) => rts.boxSelect(ids, additive);
  renderer.setRtsOverlay(
    (id) => selection.size() > 1 && selection.has(id),
    (id) => groups.slotsOf(id),
  );

  // Practice drills raise fake alerts on the agents already on the map; they
  // never reach the bridge or touch game state (see rts/practice.ts).
  const practice = new PracticeSession({
    alerts,
    agents: () =>
      state.viewMode === 'local'
        ? []
        : state.world.units.filter((u) => !u.hidden).map((u) => ({ id: u.id, coord: u.coord })),
    now: () => Date.now(),
    every: (ms, fn) => {
      const id = window.setInterval(fn, ms);
      return () => window.clearInterval(id);
    },
    onRaised: (alert) => {
      if (alert.coord) renderer.pingMinimap(alert.coord, SEVERITY_COLOR[alert.severity]);
    },
    log: (msg) => logEvent(msg, 'info'),
  });

  mountRtsHud(state, rts, {
    cityName: (unit) => cityById(unit.cityId)?.name ?? '',
    sendCommand,
    practice,
  });
  // ?practica=1 starts a drill once the map has loaded agents.
  try {
    if (new URLSearchParams(window.location.search).get('practica') === '1') {
      window.setTimeout(() => practice.start(), 3000);
    }
  } catch {
    /* no location (tests) */
  }

  // Console handle for dogfooding: __repocivRts.attention() gives the metric.
  (window as unknown as Record<string, unknown>)['__repocivRts'] = {
    attention: () => alerts.attentionStats(),
    alerts: () => alerts.all(),
    groups: () => Object.fromEntries(groups.usedSlots().map((s) => [s, groups.get(s)])),
    frames: () => renderer.pacer.stats(),
    events: () => batcherStats?.() ?? null,
    practice: {
      start: () => practice.start(),
      stop: () => practice.stop(),
    },
  };
  return rts;
}
