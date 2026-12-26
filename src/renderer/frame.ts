// ─── RepoCiv — Renderer frame: one full draw of the macro map (2D or WebGL) ───

import { axialToPixel } from '../hex.ts';
import { logger } from '../logger.ts';
import { tileKey, type Tile } from '../types.ts';
import { isLayerVisible } from '../layers.ts';
import { canRelocateCityTo } from '../map.ts';
import { HEX_SIZE } from '../constants.ts';
import { stackOffsets } from '../unitStack.ts';
import { renderScreenOverlays } from '../rendererScreen.ts';
import { resolveLocalScene3DEnabled } from '../three/renderMode.ts';
import { buildFrameIndex, inRect, shouldDrawOnMap, visibleWorldRect } from './frameIndex.ts';
import type { Renderer } from '../renderer.ts';
import { prefersReducedMotion } from '../reducedMotion.ts';
import {
  copyDrawState,
  MAX_CACHED_WAVE_HZ,
  mixHash,
  terrainCode,
  waveBakeRate,
  worldTilesId,
} from './terrainCache.ts';

const NO_NEIGHBORS: Tile[] = [];
/** Fill behind the 2D map. */
const MAP_BACKGROUND = '#0d0f08';
/** World pixels past the screen edge that still count as visible (see pass 1). */
export const CULL_MARGIN = HEX_SIZE * 3 + 160;

export function renderFrame(r: Renderer) {
  const { ctx, canvas, cam } = r;
  const webglMode = r.worldRenderMode === 'webgl' && r.threeMap !== null;

  if (webglMode) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  } else {
    ctx.fillStyle = MAP_BACKGROUND;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // Compute LOD from zoom level
  r._currentLod = r.calcLod();

  // ─── Phase 6: Local RimWorld view ───────────────────────────────────────
  const currentViewMode = r.state.viewMode === 'local' ? 'local' : 'macro';
  const viewModeChanged = currentViewMode !== r._previousViewMode;

  if (currentViewMode === 'local' && !r.localR && r._localRendererCtor) {
    r.localR = new r._localRendererCtor(canvas);
    r.localR.setupInput();
    r.localR.onRequestExit = () => r.state.enterMacroView();
    // Wire stored local-view callbacks (set from main.ts)
    r.localR.onLocalUnitHover = (unit, sx, sy) => r.localUnitHoverCb?.(unit, sx, sy);
    r.localR.onWorkbenchClick = r.localWorkbenchClickCb;
    r.localR.onLocalUnitClick = r.localUnitClickCb;
    r.localR.onNpcClick = r.localNpcClickCb;
    r.localR.onTileClick = (x, y, tile, sx, sy) => r.localTileClickCb?.(x, y, tile, sx, sy);
    r.localR.onUnitRendered = (unit, sx, sy) => r.localUnitRenderedCb?.(unit, sx, sy);
    r.localR.onZonePainted = (type, tiles) => r.onZonePaintedCb?.(type, tiles);
    r.localR.onDragAssign = (unitId, tile) => r.localDragAssignCb?.(unitId, tile);
    r.localR.setInputActive(currentViewMode === 'local');
  }

  // Handle view mode transitions
  if (viewModeChanged) {
    if (currentViewMode === 'local' && r.localR) {
      // Entering local view
      r._localExitInProgress = false;
      r.canvas.focus({ preventScroll: true });
      r.localR.startEnterTransition();
      r._previousViewMode = 'local';
    } else if (currentViewMode === 'macro' && r.localR) {
      // Exiting local view - start exit transition
      if (!r._localExitInProgress) {
        r._localExitInProgress = true;
        r.localR.startExitTransition();
      }
    } else {
      r._previousViewMode = currentViewMode;
    }
  }

  if (currentViewMode === 'local') {
    r.threeMap?.setActive(false);

    // ── 3D local view (Phase A) ──────────────────────────────────────────
    const webglLocal = r.worldRenderMode === 'webgl' && resolveLocalScene3DEnabled();
    if (webglLocal) {
      if (!r.localScene3D && !r.localScene3DLoadPromise) {
        void r.ensureLocalScene3D().catch((err) => {
          logger.error('[Renderer] Local 3D init failed, falling back to 2D', err);
        });
      }
      if (r.localScene3D && r.state.localWorld) {
        if (r.state.localWorld.repoId !== r.localWorldId3D) {
          r.localScene3D.setWorld(r.state.localWorld);
          r.localWorldId3D = r.state.localWorld.repoId;
        }
        r.localScene3D.setActive(true);
        r.localScene3D.setAgentsForPicking(r.state.getLocalUnits(), r.state.localWorld.npcs ?? []);
        // Build LocalCamState from the 2D local renderer's camera (or default)
        const cam2d = r.localR?.getCam?.() ?? { x: 0, y: 0, zoom: 1, cx: 0, cy: 0 };
        r.localScene3D.render(cam2d, r.state.getLocalUnits(), r.state.localWorld.npcs ?? [], {
          dt: r._dt,
          workbenchLabelOverlay: r.localR?.isWorkbenchLabelsVisible?.() ?? false,
          powerOverlay: r.localR?.isPowerOverlay?.() ?? false,
          temperatureOverlay: r.localR?.isTemperatureOverlay?.() ?? false,
        });
        // 2D local renderer still draws overlays (tooltips, bubbles, labels)
        r.localR?.setInputActive(false);
        r.localR?.render(r.state.getLocalUnits());
        return;
      }
      // localScene3D not ready yet — fall through to 2D as transient
    }

    // ── 2D local view (flat mode or 3D fallback) ──────────────────────────
    r.localScene3D?.setActive(false);
    r.localR?.setInputActive(true);
    if (!document.body.classList.contains('local-view')) {
      document.body.classList.add('local-view');
      r.onEnterLocalView?.();
    }
    // Layer 3 input isolation: mirror view mode into a DOM attribute
    // on the canvas so CSS and the bailIfLocal backstop have a
    // second, framework-independent signal channel.
    r.canvas.dataset['localActive'] = 'true';
    const frame = document.getElementById('local-view-frame');
    if (frame) frame.classList.remove('hidden');
    if (!r.localR) return; // still loading module — next frame will retry
    if (r.state.localWorld && r.state.localWorld.repoId !== r.localWorldId2D) {
      r.localR.setWorld(r.state.localWorld);
      r.localWorldId2D = r.state.localWorld.repoId;
    }
    r.localR.render(r.state.getLocalUnits());

    // Check if exit transition is complete
    if (r.localR && !r.localR.isTransitionComplete()) {
      return; // wait for next frame to continue transition
    }

    return;
  }

  // Exiting local view (macro mode) - but wait for exit transition to complete
  if (r._localExitInProgress && r.localR && !r.localR.isTransitionComplete()) {
    // Still in exit transition, render one more frame
    r.localR.render(r.state.getLocalUnits());
    return;
  }
  // Phase A: deactivate 3D local scene on exit
  r.localScene3D?.setActive(false);

  if (document.body.classList.contains('local-view')) {
    document.body.classList.remove('local-view');
    r.canvas.dataset['localActive'] = 'false';
    const frame = document.getElementById('local-view-frame');
    if (frame) frame.classList.add('hidden');
    r.onExitLocalView?.();
  }
  r._localExitInProgress = false;
  r.localR?.setInputActive(false);
  r._previousViewMode = 'macro';

  // Reset canvas context state after local view exit (localR leaves globalAlpha ~0)
  ctx.globalAlpha = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  ctx.save();
  ctx.translate(cam.cx, cam.cy);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-cam.x, -cam.y);

  // ─── Layer gates (applied to each rendering pass) ─────────────────
  const showStructure = isLayerVisible('structure');
  const showOps = isLayerVisible('ops');
  const showSecurity = isLayerVisible('security');
  const showLabels = isLayerVisible('labels');
  const isClean = r._cleanMode;
  const lod = r._currentLod;
  // LOD helpers: fine-grained what each zoom tier shows
  const lodLow = lod === 'low';
  const lodMed = lod === 'medium';
  const lodHigh = lod === 'high';
  // Lookups the passes below share, built once instead of inside their loops.
  const frameIdx = buildFrameIndex(r.state.world);

  // Pass 1–3: terrain (webgl / flat legacy — iso25d retired)
  if (webglMode && r.threeMap) {
    r.threeMap.setActive(true);
    r.unitR.setCoordProjector((coord) => {
      const t = r.state.world.tiles.get(tileKey(coord));
      return r.tilePixelPos(coord, t);
    });
    r.threeMap.render(r.state, r.cam, {
      fogEnabled: r.fogEnabled,
      animTime: r.animTime,
      dt: r._dt,
      lod,
      showStructure,
      showOps,
      showLabels,
    });
  } else {
    r.unitR.resetCoordProjector();

    // Only tiles on (or just off) screen are drawn. The margin covers the
    // widest thing a tile paints around its centre (bevelled sprite, decor,
    // a long city label), so nothing at the edge pops in or out.
    const view = visibleWorldRect(cam, canvas.width, canvas.height, CULL_MARGIN);
    const visible = r._visibleTiles;
    const visibleNeighbors = r._visibleNeighbors;
    visible.length = 0;
    visibleNeighbors.length = 0;
    // Everything the terrain drawing depends on, folded into one number, so
    // the terrain layer cache can tell when its last drawing is still good.
    let content = mixHash(worldTilesId(r.state.world.tiles), r.state.world.tiles.size);
    content = mixHash(content, (r.fogEnabled ? 1 : 0) | (r.hexR.assetsReady ? 2 : 0));
    let coast = false;
    for (const tile of r.state.world.tiles.values()) {
      const p = axialToPixel(tile.coord, HEX_SIZE);
      if (!inRect(view, p.x, p.y)) continue;
      // Neighbours only matter for the ocean shoreline.
      const neighbors = tile.terrain === 'ocean' ? r.getNeighbors(tile.coord) : NO_NEIGHBORS;
      if (!coast && neighbors.some((n) => n.terrain !== 'ocean')) coast = true;
      visible.push(tile);
      visibleNeighbors.push(neighbors);
      content = mixHash(
        content,
        terrainCode(tile.terrain) * 4 + (tile.revealed ? 1 : 0) + (tile.inFog ? 2 : 0),
      );
    }
    // The shoreline pulses: rebake often enough that it never jumps visibly,
    // or skip the layer when that would mean a bake about every frame.
    let terrainKey: number | null = content;
    if (coast && !prefersReducedMotion()) {
      const hz = waveBakeRate(cam.zoom);
      terrainKey = hz >= MAX_CACHED_WAVE_HZ ? null : mixHash(content, Math.floor(r.animTime * hz));
    }
    const paintTerrain = (target: CanvasRenderingContext2D) => {
      r.hexR.withContext(target, () => {
        for (let i = 0; i < visible.length; i++) {
          r.hexR.drawTileSurface(visible[i]!, r.fogEnabled, visibleNeighbors[i]!, r.animTime);
        }
      });
    };
    r.terrainCache.draw(
      ctx,
      {
        x: cam.x,
        y: cam.y,
        zoom: cam.zoom,
        cx: cam.cx,
        cy: cam.cy,
        width: canvas.width,
        height: canvas.height,
      },
      terrainKey,
      (layer) => {
        copyDrawState(ctx, layer);
        layer.setTransform(1, 0, 0, 1, 0, 0);
        layer.globalAlpha = 1;
        layer.fillStyle = MAP_BACKGROUND;
        layer.fillRect(0, 0, canvas.width, canvas.height);
        layer.translate(cam.cx, cam.cy);
        layer.scale(cam.zoom, cam.zoom);
        layer.translate(-cam.x, -cam.y);
      },
      paintTerrain,
    );

    if (showStructure) {
      for (const city of r.state.world.cities) {
        r.hexR.drawCityTerritory(city, r.animTime);
      }
    }

    const tileCount = r.state.world.tiles.size;
    if (tileCount !== r._tilesYSortedSize) {
      r._tilesYSorted = Array.from(r.state.world.tiles.values()).sort((a, b) => {
        const pa = axialToPixel(a.coord, HEX_SIZE);
        const pb = axialToPixel(b.coord, HEX_SIZE);
        return pa.y - pb.y;
      });
      r._tilesYSortedSize = tileCount;
    }
    const allTiles = r._tilesYSorted;

    const shouldDrawDecor = showStructure || showOps;
    const showTextLabels = showLabels && !lodLow;

    // Declutter (B4): at medium (overview) zoom, labelling every city is a
    // wall of overlapping pills. Show labels only for the prominent ones —
    // capitals, the selected / hovered city, and the largest few by size.
    // Zooming in (lodHigh) still reveals every label.
    let medLabelIds: Set<string> | null = null;
    if (lodMed && showTextLabels) {
      const MED_LABEL_CAP = 8;
      const cities = r.state.world.cities;
      medLabelIds = new Set(
        [...cities]
          .sort((a, b) => b.population - a.population)
          .slice(0, MED_LABEL_CAP)
          .map((c) => c.id),
      );
      for (const c of cities) if (c.isCapital) medLabelIds.add(c.id);
      if (r.selectedCity) medLabelIds.add(r.selectedCity.id);
      const hoveredCity = r.hoveredHex
        ? r.state.world.tiles.get(tileKey(r.hoveredHex))?.city
        : null;
      if (hoveredCity) medLabelIds.add(hoveredCity.id);
    }

    for (const tile of allTiles) {
      if (!shouldDrawDecor && !showTextLabels) continue;
      // City tiles always draw: their district labels sit on other hexes.
      if (!tile.city) {
        const p = axialToPixel(tile.coord, HEX_SIZE);
        if (!inRect(view, p.x, p.y)) continue;
      }

      const activeBuilding = tile.city
        ? frameIdx.activeBuildingByCity.get(tile.city.id)
        : undefined;

      if (lodLow) {
        if (tile.city && shouldDrawDecor) {
          r.hexR.drawCitySprite(tile.city, axialToPixel(tile.coord, HEX_SIZE), 0.85);
        }
        if (tile.city && tile.city.isCapital && showTextLabels) {
          r.hexR.drawCityLabel(tile.city, axialToPixel(tile.coord, HEX_SIZE), activeBuilding);
        }
        continue;
      }

      if (lodMed) {
        const pos = axialToPixel(tile.coord, HEX_SIZE);
        if (shouldDrawDecor && !isClean) {
          r.hexR.drawTerrainDecorForTile(tile, r.fogEnabled, r.animTime);
          if (tile.city) {
            const alpha = tile.inFog && r.fogEnabled ? 0.35 : 1;
            r.hexR.drawCitySprite(tile.city, pos, alpha);
          }
        }
        const labelThisCity = tile.city ? (medLabelIds?.has(tile.city.id) ?? true) : false;
        const isFocusedCity =
          tile.city &&
          (r.selectedCity?.id === tile.city.id ||
            (r.hoveredHex !== null &&
              r.hoveredHex.q === tile.coord.q &&
              r.hoveredHex.r === tile.coord.r));
        if (tile.city && showTextLabels && labelThisCity) {
          r.hexR.drawCityLabel(tile.city, pos, activeBuilding, !isFocusedCity);
        }
        if (tile.city && tile.skillHealth && showTextLabels && labelThisCity) {
          r.hexR.drawSkillHealth(tile, pos);
        }
        if (
          tile.city &&
          tile.city.districts &&
          tile.city.districts.length > 0 &&
          showTextLabels &&
          labelThisCity
        ) {
          for (const dist of tile.city.districts) {
            r.hexR.drawDistrictLabel(dist.name, axialToPixel(dist.coord, HEX_SIZE));
          }
        }
        continue;
      }

      if (lodHigh) {
        if (isClean) {
          if (tile.city && showTextLabels) {
            r.hexR.drawCityLabel(tile.city, axialToPixel(tile.coord, HEX_SIZE), activeBuilding);
          }
          if (tile.city && tile.skillHealth && showTextLabels) {
            r.hexR.drawSkillHealth(tile, axialToPixel(tile.coord, HEX_SIZE));
          }
          continue;
        }
        r.hexR.drawTileDecor(tile, r.fogEnabled, activeBuilding, r.animTime);
      }
    }
  }

  // Pass 2.5: Capital wonder flanking sprites (structure)
  if (showStructure) {
    const capital = r.state.world.cities.find((c) => c.isCapital);
    if (capital) {
      const cp = r.tilePixelPos(capital.coord, r.state.world.tiles.get(tileKey(capital.coord)));
      if (capital.wonders) {
        for (let i = 0; i < Math.min(capital.wonders.length, 2); i++) {
          const w = capital.wonders[i]!;
          const sx = cp.x + (i === 0 ? -1 : 1) * HEX_SIZE * 0.55;
          const sy = cp.y - HEX_SIZE * 0.5;
          const r = 9;
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fillStyle = '#3a3020';
          ctx.strokeStyle = '#c8a84b';
          ctx.lineWidth = 2;
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fff';
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const glyph = (w.name?.[0] ?? 'W').toUpperCase();
          ctx.fillText(glyph, sx, sy + 1);
        }
      }
    }
  }

  // Pass 2.7: Active construction indicators
  {
    for (const city of r.state.world.cities) {
      const hasActiveExp = frameIdx.activeBuildingByCity.has(city.id);
      if (!hasActiveExp) continue;
      const cp = r.tilePixelPos(city.coord, r.state.world.tiles.get(tileKey(city.coord)));
      const pulse = 0.4 + 0.3 * Math.sin(r.animTime * 3.0);
      ctx.save();
      ctx.globalAlpha = webglMode ? pulse * 0.45 : pulse;
      ctx.fillStyle = '#22C55E';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🔨', cp.x + HEX_SIZE * 0.8, cp.y + HEX_SIZE * 0.6);
      // Pulsing ring around cities with active construction
      if (hasActiveExp) {
        ctx.strokeStyle = `rgba(34, 197, 94, ${webglMode ? pulse * 0.2 : pulse * 0.5})`;
        ctx.lineWidth = webglMode ? 1 : 2;
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, HEX_SIZE * 0.85, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Pass 2.8: Security — perimeter shield indicators
  if (showSecurity) {
    for (const city of r.state.world.cities) {
      const hasSecurity = city.wonders !== undefined && city.wonders.length > 0;
      if (!hasSecurity) continue;
      const cp = r.tilePixelPos(city.coord, r.state.world.tiles.get(tileKey(city.coord)));
      ctx.save();
      ctx.fillStyle = '#d45b5b';
      ctx.globalAlpha = webglMode
        ? 0.18 + 0.08 * Math.sin(r.animTime * 2.0 + cp.x)
        : 0.4 + 0.2 * Math.sin(r.animTime * 2.0 + cp.x);
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🛡', cp.x - HEX_SIZE * 0.75, cp.y - HEX_SIZE * 0.6);
      // Perimeter hex outline
      r.drawHexHighlight(
        city.coord,
        `rgba(212, 91, 91, ${webglMode ? 0.04 + 0.03 * Math.sin(r.animTime * 1.2) : 0.12 + 0.08 * Math.sin(r.animTime * 1.2)})`,
        webglMode ? 1 : 1.5,
      );
      ctx.restore();
    }
  }

  if (r.showGrid) {
    ctx.setLineDash(webglMode ? [3, 12] : [4, 8]);
    for (const tile of r.state.world.tiles.values()) {
      r.drawHexHighlight(
        tile.coord,
        webglMode ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.08)',
        webglMode ? 0.8 : 1,
      );
    }
    ctx.setLineDash([]);
  }

  // Buildings (structure layer) — canvas markers; webgl uses 3D units mesh
  if (showStructure) {
    for (const building of r.state.world.buildings) {
      r.unitR.drawBuilding(building);
    }
  }

  // Units sharing a hex (agents in their city) stand on a small ring in it.
  r._stackOffsets = stackOffsets(
    r.state.world.units,
    (key) => !!r.state.world.tiles.get(key)?.city,
    HEX_SIZE,
  );
  r.unitR.setStackOffsets(r._stackOffsets);

  // Unit trails (ops layer; also suppressed in clean mode & low LOD)
  if (showOps && !isClean && lod !== 'low') {
    for (const unit of r.state.world.units) {
      if (unit.hidden) continue;
      r.unitR.drawUnitTrail(unit);
    }
    // Parent → ephemeral subagent tether lines
    for (const child of r.state.world.units) {
      if (child.hidden || !child.parentUnitId || !child.ephemeral) continue;
      const parent = r.state.getUnit(child.parentUnitId);
      if (!parent || parent.hidden) continue;
      if (!shouldDrawOnMap(frameIdx, child)) continue;
      r.unitR.drawSubagentLink(parent, child, r.animTime);
    }
  }

  // Units (base layer — canvas in 2D modes; 3D capsules in webgl) + badges
  if (!webglMode) {
    for (const unit of r.state.world.units) {
      if (unit.hidden) continue;
      if (unit.ephemeral && !shouldDrawOnMap(frameIdx, unit)) continue;
      r.unitR.drawUnit(unit, r.animTime, r.selectedUnit?.id ?? null, unit.ephemeral);
      const childCount = frameIdx.ephemeralChildCount.get(unit.id) ?? 0;
      if (childCount > 0) {
        r.unitR.drawSubagentCountBadge(unit, childCount, r.animTime);
      }
      if (showOps && !isClean && lod !== 'low') {
        r.unitR.drawUnitBadge(unit, r.animTime);
      }
    }
  } else if (showOps && !isClean && lod !== 'low') {
    for (const unit of r.state.world.units) {
      if (unit.hidden) continue;
      if (unit.ephemeral && !shouldDrawOnMap(frameIdx, unit)) continue;
      r.unitR.drawUnitBadge(unit, r.animTime);
      const childCount = frameIdx.ephemeralChildCount.get(unit.id) ?? 0;
      if (childCount > 0) {
        r.unitR.drawSubagentCountBadge(unit, childCount, r.animTime);
      }
    }
  }

  // Selection glow (draw on top of selected focus for glow effect)
  if (r.selectedCity && !r.selectedUnit) {
    const cityTile = r.state.world.tiles.get(tileKey(r.selectedCity.coord));
    const cityPos = r.tilePixelPos(r.selectedCity.coord, cityTile);
    const glowPulse = 0.35 + 0.2 * Math.sin(r.animTime * 2.5);
    ctx.save();
    ctx.shadowColor = '#c8a84b';
    ctx.shadowBlur = 16;
    r.drawHexHighlight(r.selectedCity.coord, `rgba(200, 168, 75, ${glowPulse})`, 3);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = `rgba(255, 245, 200, ${glowPulse * 0.85})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cityPos.x, cityPos.y, HEX_SIZE * 0.78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (r.selectedUnit) {
    const selUnit = r.state.world.units.find((u) => u.id === r.selectedUnit!.id);
    if (selUnit) {
      let sx: number, sy: number;
      if (
        selUnit.state === 'moving' &&
        selUnit.path.length > 0 &&
        selUnit.pathIndex < selUnit.path.length
      ) {
        const from = r.tilePixelPos(
          selUnit.path[selUnit.pathIndex]!,
          r.state.world.tiles.get(tileKey(selUnit.path[selUnit.pathIndex]!)),
        );
        const toCoord = selUnit.path[Math.min(selUnit.pathIndex + 1, selUnit.path.length - 1)]!;
        const to = r.tilePixelPos(toCoord, r.state.world.tiles.get(tileKey(toCoord)));
        const t = selUnit.pathProgress;
        sx = from.x + (to.x - from.x) * t;
        sy = from.y + (to.y - from.y) * t;
      } else {
        const p = r.tilePixelPos(selUnit.coord, r.state.world.tiles.get(tileKey(selUnit.coord)));
        sx = p.x;
        sy = p.y;
      }
      const glowSize = HEX_SIZE * 0.55;
      const glowPulse = 0.35 + 0.2 * Math.sin(r.animTime * 2.5);
      ctx.save();
      ctx.shadowColor = '#c8a84b';
      ctx.shadowBlur = 18;
      ctx.strokeStyle = `rgba(200, 168, 75, ${glowPulse})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx, sy, glowSize, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // ── Idle-agent highlight: pulsing cyan ring for 1s ─────────────────
  if (r._idleHighlightCoord && r._idleHighlightTime > 0) {
    r._idleHighlightTime -= r._dt;
    if (r._idleHighlightTime <= 0) {
      r._idleHighlightCoord = null;
      r._idleHighlightTime = 0;
    } else {
      const p = r.tilePixelPos(
        r._idleHighlightCoord,
        r.state.world.tiles.get(tileKey(r._idleHighlightCoord)),
      );
      const alpha = Math.min(1, r._idleHighlightTime);
      const pulse = 0.4 + 0.3 * Math.sin(r.animTime * 6.0);
      ctx.save();
      ctx.strokeStyle = `rgba(100, 200, 255, ${alpha * pulse})`;
      ctx.lineWidth = 3 / r.cam.zoom;
      ctx.beginPath();
      ctx.arc(p.x, p.y, HEX_SIZE * 0.7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (r.selectedUnit && r.actionMode === 'move') {
    r.unitR.drawMoveRange(r.selectedUnit);
    r.unitR.drawMovementPath(r.selectedUnit);
  } else if (!webglMode && showOps && !isClean && lod !== 'low') {
    for (const unit of r.state.world.units) {
      if (unit.hidden) continue;
      if (unit.path.length > 1 && (unit.state === 'moving' || r.selectedUnit?.id === unit.id)) {
        r.unitR.drawMovementPath(unit);
      }
    }
  }

  // Update breadcrumb for current selection
  r.updateBreadcrumb(r.selectedUnit, r.selectedCity);

  if (r.showDebug) {
    for (const tile of r.state.world.tiles.values()) {
      r.drawHexHighlight(tile.coord, '#ff000040', 1);
      const wp = r.tilePixelPos(tile.coord, tile);
      ctx.save();
      ctx.fillStyle = '#ff0000';
      ctx.font = '9px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${tile.coord.q},${tile.coord.r}`, wp.x, wp.y + HEX_SIZE * 0.6);
      ctx.restore();
    }
  }

  if (r.hoveredHex && !r.isDragging) {
    const tile = r.state.world.tiles.get(tileKey(r.hoveredHex));
    const unitHere = r.state.getUnitAt(r.hoveredHex);
    if (r._placingMode) {
      // In placing mode: highlight only empty hexes with bright green
      if (!tile?.city && !unitHere) {
        r.drawHexHighlight(r.hoveredHex, '#00ff00cc', 3);
      } else {
        r.drawHexHighlight(r.hoveredHex, '#ff3333aa', 2);
      }
    } else if (r._cityRelocateMode && r.draggedCity && r.relocateDragActive) {
      const ok = canRelocateCityTo(r.state.world, r.draggedCity, r.hoveredHex);
      r.drawHexHighlight(r.hoveredHex, ok ? '#00ff00cc' : '#ff3333aa', 3);
    } else {
      r.drawHexHighlight(r.hoveredHex, '#c8a84b80', 2);
    }
  }

  ctx.restore();

  // ─── Screen-space overlays (extracted to rendererScreen.ts) ────────────
  renderScreenOverlays(r.screenOverlayState());
}
