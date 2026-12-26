// ─── RepoCiv — Local Renderer (isometric office view) ─────────────────────────
// Types
import type { LocalWorld, LocalTile, LocalUnit, ZoneType } from './types.ts';
import { loadOfficeAtlas } from './officeAtlas.ts';
import { darkenHex } from './isoOfficeRenderer.ts';
import { EXT_COLOR } from './extColors.ts';
import { buildIsoStaticLayer } from './localStaticLayers.ts';
import {
  renderIso as renderIsoModule,
  drawIsoTile as drawIsoTileModule,
  isoProject as isoProjectFn,
} from './isoLocalRenderer.ts';

// Extracted submodules
import type { CameraState, CamAnim } from './localRenderer/state.ts';
import {
  calcLod,
  screenToTile,
  getTile as cameraGetTile,
  visibleTileRect,
  centerOnWorld,
  jumpToTile as cameraJumpToTile,
  animateCamera as cameraAnimate,
  tickCameraAnimation,
} from './localRenderer/camera.ts';
import { getUnitAt, getNpcAt, drawDragAssignLine } from './localRenderer/unitDrawing.ts';
import {
  createInputState,
  setInputActive as inputSetActive,
  finalizeZonePaint,
  wasDrag as inputWasDrag,
  getZoneForShortcut,
  type InputState,
} from './localRenderer/input.ts';
import {
  createTransitionState,
  startEnterTransition,
  startExitTransition,
  isTransitionComplete,
  getTransitionAlpha,
  resetTransition as transReset,
  tickIntroZoom,
  type TransitionState,
} from './localRenderer/transitions.ts';
import { handleWheelZoom } from './localRenderer/camera.ts';

// ISO zone ambient colors
const ISO_ZONE_LIGHT: Record<string, string> = {
  team_cluster: 'rgba(200, 220, 255, 0.08)',
  meeting: 'rgba(255, 230, 180, 0.08)',
  focus: 'rgba(200, 255, 210, 0.06)',
  break: 'rgba(255, 200, 180, 0.07)',
  infra: 'rgba(220, 230, 245, 0.06)',
  reception: 'rgba(255, 240, 220, 0.08)',
  biophilic: 'rgba(200, 255, 245, 0.06)',
};

// The office drawing is cached until the repo, its desks or its dense rooms change.
export function staticLayerKey(world: LocalWorld): string {
  const desks = world.rooms.reduce((n, r) => n + r.workbenches.length, 0);
  return `${world.repoId}:${desks}:${world.rooms.filter((r) => r.highDensity).length}`;
}

// ─── Main renderer class ───────────────────────────────────────────────────────
export class LocalRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private world: LocalWorld | null = null;
  private tokens: Record<string, string> = {};
  private isoStaticLayer: HTMLCanvasElement | null = null;
  private isoStaticWorldId: string | null = null;
  private _isoStaticOffsetX = 0;
  private _isoStaticOffsetY = 0;
  private doorOpenStates = new Map<string, number>();
  private lastFrameTime = performance.now();
  private _fpsFrames = 0;
  private _fpsLastTime = 0;
  private _fpsValue = 0;
  private _cleanMode = false;
  private _currentLod: 'low' | 'medium' | 'high' = 'medium';
  private _powerOverlay = false;
  private _workbenchLabelOverlay = false;
  private _debugOverlay = false;
  private _temperatureOverlay = false;
  private _localUnits: LocalUnit[] = [];
  /** @internal accessed from unitDrawing */
  private input: InputState;
  private trans: TransitionState;
  private cam: CameraState = { x: 0, y: 0, cx: 0, cy: 0, zoom: 1 };
  private _camAnim: CamAnim | null = null;

  // Callbacks
  hoveredTile: { x: number; y: number } | null = null;
  onTileClick:
    ((x: number, y: number, tile: LocalTile | null, sx: number, sy: number) => void) | null = null;
  onTileHover: ((x: number, y: number, tile: LocalTile | null) => void) | null = null;
  onTileDblClick: ((x: number, y: number, tile: LocalTile | null) => void) | null = null;
  onLocalUnitClick: ((unit: LocalUnit, sx: number, sy: number) => void) | null = null;
  onWorkbenchClick: ((tile: LocalTile, sx: number, sy: number) => void) | null = null;
  onLocalUnitHover: ((unit: LocalUnit | null, sx: number, sy: number) => void) | null = null;
  onNpcClick: ((npc: import('./types.ts').LocalNpc, sx: number, sy: number) => void) | null = null;
  onUnitRendered: ((unit: LocalUnit, sx: number, sy: number) => void) | null = null;
  onExitLocalView: (() => void) | null = null;
  onZonePainted: ((type: ZoneType, tiles: Array<{ x: number; y: number }>) => void) | null = null;
  onRequestExit: (() => void) | null = null;
  onDragAssign: ((unitId: string, workbenchTile: LocalTile) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.input = createInputState(this.cam);
    this.trans = createTransitionState();
    this.resize();
    this.cacheTokens();
  }

  private cacheTokens() {
    const style = getComputedStyle(document.documentElement);
    this.tokens = {
      base: style.getPropertyValue('--lt-base').trim() || '#0C0C0C',
      surface: style.getPropertyValue('--lt-surface').trim() || '#141414',
      border: style.getPropertyValue('--lt-border').trim() || '#262626',
      zinc800: style.getPropertyValue('--lt-zinc-800').trim() || '#27272A',
      zinc600: style.getPropertyValue('--lt-zinc-600').trim() || '#52525B',
      zinc400: style.getPropertyValue('--lt-zinc-400').trim() || '#A1A1AA',
      zinc50: style.getPropertyValue('--lt-zinc-50').trim() || '#FAFAFA',
      amber500: style.getPropertyValue('--lt-amber-500').trim() || '#F59E0B',
      amber400: style.getPropertyValue('--lt-amber-400').trim() || '#FBBF24',
      error: style.getPropertyValue('--lt-error').trim() || '#EF4444',
      success: style.getPropertyValue('--lt-success').trim() || '#22C55E',
      fontMono: style.getPropertyValue('--lt-font-mono').trim() || "'JetBrains Mono', monospace",
    };
  }

  setWorld(world: LocalWorld) {
    this.world = world;
    this.isoStaticLayer = null;
    this._camAnim = null;
    void loadOfficeAtlas().then((ok) => {
      if (ok) {
        this.isoStaticLayer = null;
      }
    });
    centerOnWorld(this.cam, world);
  }

  private resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    this.cam.cx = this.canvas.width / 2;
    this.cam.cy = this.canvas.height / 2;
  }

  setCleanMode(v: boolean): void {
    this._cleanMode = v;
  }
  isCleanMode(): boolean {
    return this._cleanMode;
  }
  toggleWorkbenchLabels(): boolean {
    this._workbenchLabelOverlay = !this._workbenchLabelOverlay;
    return this._workbenchLabelOverlay;
  }
  isWorkbenchLabelsVisible(): boolean {
    return this._workbenchLabelOverlay;
  }
  toggleDebugOverlay(): boolean {
    this._debugOverlay = !this._debugOverlay;
    return this._debugOverlay;
  }
  isDebugOverlay(): boolean {
    return this._debugOverlay;
  }
  togglePowerOverlay(): boolean {
    this._powerOverlay = !this._powerOverlay;
    return this._powerOverlay;
  }
  isPowerOverlay(): boolean {
    return this._powerOverlay;
  }
  toggleTemperatureOverlay(): boolean {
    this._temperatureOverlay = !this._temperatureOverlay;
    return this._temperatureOverlay;
  }
  isTemperatureOverlay(): boolean {
    return this._temperatureOverlay;
  }
  /** Phase A: expose camera state for LocalScene3D sync. */
  getCam(): CameraState {
    return this.cam;
  }
  /** Pan the local-view camera by a screen-space delta (px at zoom=1). */
  panBy(dx: number, dy: number): void {
    this.cam.x += dx / this.cam.zoom;
    this.cam.y += dy / this.cam.zoom;
    this._camAnim = null;
  }
  setInputActive(v: boolean): void {
    inputSetActive(this.input, v);
  }
  setZonePaintMode(type: ZoneType | null): void {
    this.input.zonePaintMode = type;
    this.input.zonePaintStart = null;
    this.input.zonePaintCurrent = null;
  }

  startEnterTransition(): void {
    startEnterTransition(this.trans, { value: true });
    this.input.inputActive = true;
  }
  startExitTransition(): void {
    startExitTransition(this.trans, { value: false });
    this.input.isDragging = false;
    this.input.zonePaintStart = null;
    this.input.zonePaintCurrent = null;
  }
  isTransitionComplete(): boolean {
    return isTransitionComplete(this.trans);
  }
  private _getTransitionAlpha(): number {
    return getTransitionAlpha(this.trans);
  }
  resetTransition(): void {
    transReset(this.trans);
  }

  private calcLod(): 'low' | 'medium' | 'high' {
    return calcLod(this.cam.zoom);
  }
  getCamera() {
    return this.cam;
  }

  jumpToTile(tileX: number, tileY: number) {
    cameraJumpToTile(this.cam, tileX, tileY);
  }
  animateCameraTo(px: number, py: number, duration = 400): void {
    this._camAnim = cameraAnimate(this.cam, px, py, duration);
  }
  animateCameraToGrid(gridX: number, gridY: number, duration = 400): void {
    const p = isoProjectFn(gridX, gridY);
    this.animateCameraTo(p.px, p.py, duration);
  }

  // ─── Input setup ──────────────────────────────────────────────────────────
  setupInput() {
    const canvas = this.canvas;
    const stopBubble = (e: MouseEvent) => e.stopImmediatePropagation();

    canvas.addEventListener('mousedown', (e) => {
      stopBubble(e);
      if (!this.input.inputActive) return;
      if (e.button === 0) {
        if (this.input.zonePaintMode) {
          const rect = canvas.getBoundingClientRect();
          const tile = this.screenToTile(e.clientX - rect.left, e.clientY - rect.top);
          if (tile) {
            this.input.zonePaintStart = { x: tile.x, y: tile.y };
            this.input.zonePaintCurrent = { x: tile.x, y: tile.y };
          }
        } else {
          const rect = canvas.getBoundingClientRect();
          const wx = e.clientX - rect.left;
          const wy = e.clientY - rect.top;
          const unit = this.getUnitAt(wx, wy);
          if (unit && !unit.despawning) {
            this.input.dragAssignState = 'dragging';
            this.input.dragAssignUnit = unit;
            this.input.dragAssignMouseX = wx;
            this.input.dragAssignMouseY = wy;
            return;
          }
          this.input.isDragging = true;
          this.input.dragStart = { x: e.clientX, y: e.clientY };
          this.input.camStart = { x: this.cam.x, y: this.cam.y };
          this._camAnim = null;
        }
      }
    });

    canvas.addEventListener('mousemove', (e) => {
      if (!this.input.inputActive) return;
      const rect = canvas.getBoundingClientRect();
      const wx = e.clientX - rect.left;
      const wy = e.clientY - rect.top;
      const tile = this.screenToTile(wx, wy);
      this.hoveredTile = tile;
      if (this.input.dragAssignState === 'dragging') {
        this.input.dragAssignMouseX = wx;
        this.input.dragAssignMouseY = wy;
      }
      if (this.input.zonePaintMode && this.input.zonePaintStart && tile)
        this.input.zonePaintCurrent = { x: tile.x, y: tile.y };
      const hoveredUnit = this.getUnitAt(wx, wy);
      if (hoveredUnit !== this.input.hoveredUnit) {
        this.input.hoveredUnit = hoveredUnit;
        this.onLocalUnitHover?.(hoveredUnit, wx, wy);
      }
      if (this.input.isDragging) {
        this.cam.x = this.input.camStart.x - (wx - this.input.dragStart.x) / this.cam.zoom;
        this.cam.y = this.input.camStart.y - (wy - this.input.dragStart.y) / this.cam.zoom;
      }
      if (tile) this.onTileHover?.(tile.x, tile.y, this.getTile(tile.x, tile.y));
    });

    canvas.addEventListener('mouseup', (e) => {
      stopBubble(e);
      if (!this.input.inputActive) return;
      if (e.button === 0) {
        if (this.input.dragAssignState === 'dragging' && this.input.dragAssignUnit) {
          const rect = canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const tile = this.screenToTile(sx, sy);
          if (tile) {
            const t = this.getTile(tile.x, tile.y);
            if (t?.workbench) this.onDragAssign?.(this.input.dragAssignUnit.id, t);
          }
          this.input.dragAssignState = 'idle';
          this.input.dragAssignUnit = null;
          return;
        }
        if (this.input.zonePaintMode && this.input.zonePaintStart && this.input.zonePaintCurrent) {
          finalizeZonePaint(this.input, this.world, this.onZonePainted, (x, y) =>
            this.getTile(x, y),
          );
          this.input.zonePaintStart = null;
          this.input.zonePaintCurrent = null;
        } else if (!inputWasDrag(e, this.input)) {
          const rect = canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const tile = this.screenToTile(sx, sy);
          if (tile) {
            const unit = this.getUnitAt(sx, sy);
            if (unit) this.onLocalUnitClick?.(unit, sx, sy);
            else {
              const npc = this.getNpcAt(sx, sy);
              if (npc) this.onNpcClick?.(npc, sx, sy);
              else {
                const t = this.getTile(tile.x, tile.y);
                if (t?.workbench) this.onWorkbenchClick?.(t, sx, sy);
                else this.onTileClick?.(tile.x, tile.y, t, sx, sy);
              }
            }
          }
        }
      }
      this.input.isDragging = false;
    });

    canvas.addEventListener('dblclick', (e) => {
      stopBubble(e);
      if (!this.input.inputActive) return;
      const rect = canvas.getBoundingClientRect();
      const tile = this.screenToTile(e.clientX - rect.left, e.clientY - rect.top);
      if (tile) this.onTileDblClick?.(tile.x, tile.y, this.getTile(tile.x, tile.y));
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.input.inputActive) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        handleWheelZoom(this.cam, e.deltaY, e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false },
    );

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => {
      if (!this.input.inputActive) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        this.togglePowerOverlay();
      }
      if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        this.toggleTemperatureOverlay();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (this.input.dragAssignState === 'dragging') {
          this.input.dragAssignState = 'idle';
          this.input.dragAssignUnit = null;
          return;
        }
        if (this.input.zonePaintMode) {
          this.setZonePaintMode(null);
          return;
        }
        this.onRequestExit?.();
        return;
      }
      if (e.shiftKey) {
        const type = getZoneForShortcut(e.key);
        if (type) {
          e.preventDefault();
          this.setZonePaintMode(this.input.zonePaintMode === type ? null : type);
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          this.setZonePaintMode(null);
        }
      }
    });
  }

  private screenToTile(sx: number, sy: number): { x: number; y: number } | null {
    return screenToTile(this.cam, sx, sy);
  }

  private getTile(x: number, y: number): LocalTile | null {
    return cameraGetTile(this.world, x, y);
  }

  private getUnitAt(screenX: number, screenY: number): LocalUnit | null {
    return getUnitAt(this.cam, this._localUnits, this.world, screenX, screenY);
  }

  private getNpcAt(screenX: number, screenY: number): import('./types.ts').LocalNpc | null {
    return getNpcAt(this.cam, this.world, screenX, screenY);
  }

  private visibleTileRect(): { x0: number; y0: number; x1: number; y1: number } {
    if (!this.world) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    return visibleTileRect(this.cam, this.canvas.width, this.canvas.height, this.world);
  }

  private rebuildIsoStaticLayer() {
    if (!this.world) return;
    const world = this.world;
    const result = buildIsoStaticLayer({
      world,
      isoTileW: 48,
      isoTileH: 24,
      isoWallH: 30,
      fontMono: this.tokens.fontMono ?? "'JetBrains Mono', monospace",
      extColor: EXT_COLOR,
      zoneLight: ISO_ZONE_LIGHT,
      isoProject: isoProjectFn,
      drawIsoTile: (
        ctx: CanvasRenderingContext2D,
        tile: LocalTile,
        x: number,
        y: number,
        currentWorld: LocalWorld,
      ) => {
        drawIsoTileModule(
          {
            ctx,
            world: currentWorld,
            tokens: this.tokens,
            extColor: EXT_COLOR,
            doorOpenStates: this.doorOpenStates,
            darkenHex: (hex: string, pct: number) => darkenHex(hex, pct),
          },
          tile,
          x,
          y,
          currentWorld,
        );
      },
    });
    this._isoStaticOffsetX = result.offsetX;
    this._isoStaticOffsetY = result.offsetY;
    this.isoStaticLayer = result.canvas;
    this.isoStaticWorldId = staticLayerKey(world);
  }

  // ─── Render ────────────────────────────────────────────────────────────────
  render(localUnits: LocalUnit[]) {
    this._localUnits = localUnits;
    const { ctx, canvas, cam, world } = this;

    const transitionAlpha = this._getTransitionAlpha();
    if (transitionAlpha <= 0 && this.trans.state === 'exiting') {
      this.trans.state = null;
      this.onExitLocalView?.();
      return;
    }
    if (transitionAlpha >= 1 && this.trans.state === 'entering') this.trans.state = 'active';
    if (!world) return;

    this._currentLod = this.calcLod();
    const lodLow = this._currentLod === 'low';
    const now = performance.now();
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.1);
    this.lastFrameTime = now;

    this._camAnim = tickCameraAnimation(this._camAnim, this.cam, now);

    const iz = tickIntroZoom(this.trans, now);
    if (iz.active) this.cam.zoom = iz.zoom;

    this._fpsFrames++;
    if (now - this._fpsLastTime >= 1000) {
      this._fpsValue = this._fpsFrames;
      this._fpsFrames = 0;
      this._fpsLastTime = now;
    }

    const cacheKey = staticLayerKey(world);
    // Ground the sector on a dark, faintly warm slate rather than the old
    // paper-white (#FFF8F3). Three reasons it was wrong: it blew out every part
    // of the frame the office does not cover, it fought the diegetic monitor
    // framing around it (gold-on-black brackets, scanlines, LOCAL SECTOR), and
    // it made the local view read as a different application than the map you
    // just came from. Dark ground also lets the light floors and desks carry
    // the eye, which is the whole point of the view.
    ctx.globalAlpha = transitionAlpha;
    ctx.fillStyle = '#14171C';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;

    // Vignette: lift the centre slightly and sink the corners, so the office
    // sits in a pool of light instead of on a flat field.
    const bgGrad = ctx.createRadialGradient(
      canvas.width / 2,
      canvas.height / 2,
      0,
      canvas.width / 2,
      canvas.height / 2,
      Math.max(canvas.width, canvas.height) * 0.7,
    );
    bgGrad.addColorStop(0, 'rgba(86, 96, 112, 0.22)');
    bgGrad.addColorStop(0.55, 'rgba(40, 46, 56, 0.12)');
    bgGrad.addColorStop(1, 'rgba(4, 6, 9, 0.55)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.translate(cam.cx, cam.cy);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    if (!this.isoStaticLayer || this.isoStaticWorldId !== cacheKey) this.rebuildIsoStaticLayer();
    renderIsoModule({
      ctx: this.ctx,
      cam: this.cam,
      world,
      localUnits,
      dt,
      lodLow,
      view: this.visibleTileRect(),
      tokens: this.tokens,
      extColor: EXT_COLOR,
      isoStaticLayer: this.isoStaticLayer,
      isoStaticOffsetX: this._isoStaticOffsetX,
      isoStaticOffsetY: this._isoStaticOffsetY,
      powerOverlay: this._powerOverlay,
      temperatureOverlay: this._temperatureOverlay,
      workbenchLabelOverlay: this._workbenchLabelOverlay,
      debugOverlay: this._debugOverlay,
      zonePaintMode: this.input.zonePaintMode,
      zonePaintStart: this.input.zonePaintStart,
      zonePaintCurrent: this.input.zonePaintCurrent,
      hoveredTile: this.hoveredTile,
      hoveredUnit: this.input.hoveredUnit,
      doorOpenStates: this.doorOpenStates,
      fpsValue: this._fpsValue,
      onUnitRendered: this.onUnitRendered,
      darkenHex: (hex: string, pct: number) => darkenHex(hex, pct),
    });
    if (this.input.dragAssignState === 'dragging' && this.input.dragAssignUnit) {
      drawDragAssignLine(
        ctx,
        cam,
        this.input.dragAssignUnit,
        this.input.dragAssignMouseX,
        this.input.dragAssignMouseY,
      );
    }
    ctx.restore();
    const grad = ctx.createRadialGradient(
      canvas.width / 2,
      canvas.height / 2,
      0,
      canvas.width / 2,
      canvas.height / 2,
      canvas.width,
    );
    grad.addColorStop(0, 'rgba(255, 248, 243, 0)');
    grad.addColorStop(0.65, 'rgba(255, 240, 230, 0)');
    grad.addColorStop(1, 'rgba(245, 220, 205, 0.35)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
}
