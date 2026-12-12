// Renderer WebGL map: lazy Three.js scene creation and render-mode switching

import { logger } from '../logger.ts';
import {
  type WorldRenderMode,
  persistRenderMode,
  loadThreeMapRenderer,
} from '../three/renderMode.ts';
import { threeOverlays } from './threeOverlays.ts';
import type { Renderer } from '../renderer.ts';

export async function setRendererWorldMode(r: Renderer, mode: WorldRenderMode): Promise<void> {
  if (mode === r.worldRenderMode && (mode !== 'webgl' || r.threeMap)) return;

  if (mode === 'webgl') {
    // Persist intent before the lazy Three.js import so hotkey 3 is
    // observable immediately; revert to flat below if init fails.
    persistRenderMode('webgl');
    try {
      await r.ensureThreeMap();
    } catch (err) {
      logger.error('[Renderer] WebGL init failed, falling back to flat', err);
      mode = 'flat';
    }
    if (mode === 'webgl' && r.threeMap) {
      r.worldRenderMode = 'webgl';
      persistRenderMode('webgl');
      r.threeMap.setActive(true);
      r.threeMap.resize();
      r.canvas.classList.add('webgl-overlay');
      return;
    }
    mode = 'flat';
  }

  r.worldRenderMode = mode;
  persistRenderMode(mode);
  r.threeMap?.setActive(false);
  r.localScene3D?.setActive(false); // Phase A: deactivate 3D local on flat
  r.canvas.classList.remove('webgl-overlay');
}

export async function ensureRendererThreeMap(r: Renderer): Promise<void> {
  if (r.threeMap) return;
  if (!r.threeLoadPromise) {
    r.threeLoadPromise = (async () => {
      r.threeContainer = r.threeContainer ?? document.getElementById('three-container');
      if (!r.threeContainer) {
        throw new Error('#three-container not found');
      }
      const [ThreeMapRenderer, popupMod, flashMod] = await Promise.all([
        loadThreeMapRenderer(),
        import('../three/TilePopup3D.ts'),
        import('../three/TileFlash3D.ts'),
      ]);
      threeOverlays.tilePopup = popupMod;
      threeOverlays.tileFlash = flashMod;
      r.threeMap = new ThreeMapRenderer(r.threeContainer);
    })();
  }
  try {
    await r.threeLoadPromise;
  } catch (err) {
    r.threeLoadPromise = null;
    throw err;
  }
  if (!r.threeMap) {
    throw new Error('ThreeMapRenderer failed to initialize');
  }
}
