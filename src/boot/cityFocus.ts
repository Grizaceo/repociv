// City selection, wonder focus requests and spatial gestures (wired once at boot)

import type { Renderer } from '../renderer.ts';
import type { BridgeEvents } from '../bridge.ts';
import type { GameState } from '../game.ts';
import { DEFAULT_USER_UNIT_ID, getFirstUserUnit } from './firstUnit.ts';
import {
  showUnitPanel,
  hideUnitPanel,
  closeSidePanel,
  openCityPanel,
  loadGitInfo,
  loadFilesInfo,
} from '../ui/index.ts';
import { selectHero } from '../ui/hudWiring.ts';
import { rtsOnPrimarySelect } from '../rts/rtsBinding.ts';
import { showDirectivePreview, showContextMenu, showDragTooltip } from '../ui/spatialPreview.ts';
import { sendCommand } from '../commandBus.ts';
import { recordGesture } from '../directiveLearner.ts';
import { tileKey } from '../types.ts';
import { notifyTilePicked } from '../ui/constructionPanel.ts';
import { logEvent } from '../ui/hud.ts';
import { initBubbleLayer } from '../ui/actionBubbles.ts';
import { findCityByWonderSelection, findNearbyCities } from '../wonders/cityLookup.ts';
import type { City } from '../types.ts';

export async function wireCityFocus({
  state,
  renderer,
  bridge,
}: {
  state: GameState;
  renderer: Renderer;
  bridge: BridgeEvents;
}): Promise<void> {
  // Canvas click → select unit / open city panels
  renderer.onUnitSelect = (unit) => {
    rtsOnPrimarySelect(unit);
    if (unit) selectHero(unit, renderer, state, bridge);
    else {
      hideUnitPanel();
      closeSidePanel();
    }
  };
  let _selectedCityId: string | null = null;

  function _publishWonderContext(cityId?: string | null): void {
    const selected = cityId ? (state.world.cities.find((c) => c.id === cityId) ?? null) : null;
    window.dispatchEvent(
      new CustomEvent('repociv:wonder-context', {
        detail: {
          cities: state.world.cities.map((c) => ({ id: c.id, name: c.name, repoPath: c.repoPath })),
          selectedCityId: selected?.id ?? cityId ?? _selectedCityId,
          selectedRepoPath: selected?.repoPath ?? null,
        },
      }),
    );
  }

  function _enterLocalViewForCity(city: City): void {
    // No bridge command here. Entering a sector is a view change, not an intent
    // the executor acts on: `enter_local` is not in CommandType and carries no
    // `target`, so every entry fired a rejected command and surfaced
    // "WS command rejected: Missing required fields: {'target'}" to the user.
    // The local world is built client-side from GET /api/files/<repoId>.
    state.enterLocalView(city.id).catch(() => state.enterLocalViewMock(city.id));
    initBubbleLayer();
    // Any wonder that is open follows us into the local view.
    void import('../ui/wonderVignette.ts').then((m) => m.pushContextToOpenWonder('local'));
  }

  function _primeMissionComposerForCity(city: City): void {
    const unit = getFirstUserUnit(state);
    if (!unit) return;
    state.selectUnit(unit);
    renderer.selectUnit(unit);
    showUnitPanel(unit, state);
    const missionInput = document.getElementById('mission-input') as HTMLInputElement | null;
    if (missionInput) {
      missionInput.placeholder = `Misión para ${city.name} (${city.id})`;
      missionInput.focus();
    }
  }

  function _focusCityRequest(detail: {
    cityId?: string;
    repoPath?: string;
    nodePath?: string;
    mode?: 'macro' | 'local';
    source?: string;
  }): void {
    const cityQuery = detail.cityId ?? '';
    const target = findCityByWonderSelection(
      state.world.cities,
      cityQuery,
      detail.repoPath ?? detail.nodePath,
    );
    if (target) {
      const fullCity = state.world.cities.find((c) => c.id === target.id);
      if (!fullCity) return;

      // Si el usuario está enfocado en una unidad, no mover la cámara
      if (!state.selectedUnit) renderer.centerOn(fullCity.coord);

      renderer.onCitySelect?.(fullCity.id);
      if (detail.mode === 'local' && fullCity.repoPath) {
        _enterLocalViewForCity(fullCity);
      }
      logEvent(`📍 ${detail.source ?? 'Wonder'} → ${fullCity.name}`, 'info');
      return;
    }

    const nearby = findNearbyCities(
      state.world.cities,
      detail.repoPath || detail.nodePath || detail.cityId || '',
    );
    if (nearby.length > 0) {
      logEvent(
        `⚠ Sin match exacto para ${detail.cityId || detail.repoPath || detail.nodePath}. Cercanas: ${nearby.map((entry) => entry.city.name).join(', ')}`,
        'warn',
      );
      return;
    }
    logEvent(
      `⚠ RepoCiv no encontró ciudad para ${detail.cityId || detail.repoPath || detail.nodePath}`,
      'warn',
    );
  }

  renderer.onCitySelect = (cityId) => {
    _selectedCityId = cityId;
    const city = state.world.cities.find((c) => c.id === cityId);
    if (city) {
      const activeBuildings = state.world.buildings.filter((b) => b.cityId === cityId);
      const tile = state.world.tiles.get(tileKey(city.coord));
      // Show loading state immediately, then resolve asynchronously
      openCityPanel(city, activeBuildings, tile);
    }
    loadGitInfo(cityId);
    loadFilesInfo(cityId);
    _publishWonderContext(cityId);
    window.dispatchEvent(
      new CustomEvent('repociv:city-selected', {
        detail: { cityId, repoPath: state.world.cities.find((c) => c.id === cityId)?.repoPath },
      }),
    );
  };
  _publishWonderContext(null);

  // Listener para "Ver feed completo →" desde el widget Gaceta
  window.addEventListener('repociv:open-city', (e: Event) => {
    const detail = (e as CustomEvent).detail as { repo?: string } | undefined;
    if (!detail?.repo) return;
    const target = state.world.cities.find(
      (c) =>
        c.id.toLowerCase() === detail.repo!.toLowerCase() ||
        (c.name || '').toLowerCase() === detail.repo!.toLowerCase(),
    );
    if (target && renderer.onCitySelect) renderer.onCitySelect(target.id);
  });

  // ─── Wonder ↔ RepoCiv bidirectional focus (generic, any connected wonder) ──
  window.addEventListener('repociv:wonder-focus-city', (e: Event) => {
    const detail = (e as CustomEvent).detail as
      { cityId: string; mode: 'macro' | 'local' } | undefined;
    if (!detail?.cityId) return;
    _focusCityRequest({ cityId: detail.cityId, mode: detail.mode, source: 'Wonder focus' });
  });

  window.addEventListener('repociv:wonder-selection', (e: Event) => {
    const detail = (e as CustomEvent).detail as
      { nodeId: string; nodePath: string; nodeType: string } | undefined;
    if (!detail?.nodeId && !detail?.nodePath) return;
    _focusCityRequest({
      cityId: detail?.nodeId,
      nodePath: detail?.nodePath,
      source: `Wonder ${detail?.nodeType ?? 'selection'}`,
    });
  });

  window.addEventListener('repociv:focus-city-request', (e: Event) => {
    const detail = (e as CustomEvent).detail as
      | {
          cityId?: string;
          repoPath?: string;
          nodePath?: string;
          mode?: 'macro' | 'local';
          source?: string;
        }
      | undefined;
    if (!detail) return;
    _focusCityRequest(detail);
  });

  window.addEventListener('repociv:open-local-view-request', (e: Event) => {
    const detail = (e as CustomEvent).detail as { cityId?: string; repoPath?: string } | undefined;
    if (!detail?.cityId) return;
    const city = state.world.cities.find((c) => c.id === detail.cityId);
    if (!city) return;
    _enterLocalViewForCity(city);
  });

  window.addEventListener('repociv:city-mission-request', async (e: Event) => {
    const detail = (e as CustomEvent).detail as { cityId?: string } | undefined;
    if (!detail?.cityId) return;
    const city = state.world.cities.find((c) => c.id === detail.cityId);
    if (!city) return;
    if (!(await Promise.resolve(true))) return;

    if (!state.selectedUnit) renderer.centerOn(city.coord);

    renderer.onCitySelect?.(city.id);
    _primeMissionComposerForCity(city);
    logEvent(`🧪 Mission composer preparado para ${city.name}`, 'info');
  });

  renderer.onTileInspect = (cityName, coord, repoPath) => {
    bridge.send('tile_inspected', { cityName, coord, repoPath });
  };
  renderer.onEmptyTileClick = (coord) => {
    notifyTilePicked(coord);
  };

  // ─── Fase 5: Spatial gestures → preview card → command bus ──────────────────
  renderer.onSpatialGesture = (directive, screenPos) => {
    showDirectivePreview(
      directive,
      screenPos,
      (draft) => {
        void sendCommand(draft).then((res) => {
          if (res.ok) {
            void recordGesture({
              commandId: res.commandId,
              gesture: directive.gesture,
              agentId: String(draft.payload?.['unit'] ?? DEFAULT_USER_UNIT_ID),
              cmdType: draft.type,
              target: draft.target,
            });
          }
        });
      },
      () => {},
    );
  };
  renderer.onContextMenu = (items, screenPos) => {
    showContextMenu(items, screenPos, (draft) => {
      void sendCommand(draft);
    });
  };

  // ─── Fase 9: Drag tooltip with suggestion autocomplete ─────────────────────
  renderer.onDragUpdate = (gesture, agentId, screenPos, dropTarget) => {
    showDragTooltip(gesture, agentId, screenPos, dropTarget);
  };

  // ─── Phase 6: Double-click city → enter RimWorld local view ─────────────────
  renderer.onEnterLocal = (repoId, _rootPath) => {
    const city = state.world.cities.find((c) => c.id === repoId);
    if (!city) return;
    _enterLocalViewForCity(city);
  };
}
