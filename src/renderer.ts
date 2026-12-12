// ─── RepoCiv — Renderer (orquestador) ────────────────────────────────────────
import { type Axial, worldToAxial, axialToPixel, type Camera, screenToWorld } from './hex.ts';
import { logger } from './logger.ts';
import { type Unit, type Tile, type City, tileKey } from './types.ts';
import type { MapEditorTool, Terrain } from './types.ts';
import { type GameState } from './game.ts';
import { HexRenderer } from './hexRenderer.ts';
import { UnitRenderer } from './unitRenderer.ts';
import { MinimapRenderer } from './minimapRenderer.ts';
import { subscribe as subscribeLayers } from './layers.ts';
// LocalRenderer is lazy-loaded on first local-view entry to keep main bundle small.
type LocalRendererType = import('./localRenderer.ts').LocalRenderer;
import { contextMenuForCity, type SpatialDirective } from './spatialDirectives.ts';
import { canRelocateCityTo, type ScannedRepo } from './map.ts';
import { endMapEditGroup, redoMapEdit, undoMapEdit } from './mapEditHistory.ts';
import { applyNationsToWorld } from './nations.ts';
import { invalidatePathCache } from './pathfinding.ts';
import { refreshCityList } from './ui/constructionPanel.ts';
import { HEX_SIZE } from './constants.ts';
import { pickOnHex, type StackOffset } from './unitStack.ts';
import type { ScreenOverlayState } from './rendererScreen.ts';
import {
  type WorldRenderMode,
  persistRenderMode,
  loadThreeMapRenderer,
  loadLocalScene3D,
} from './three/renderMode.ts';
import { terrainElevation } from './isoHex.ts';
import { FramePacer, cameraSignature } from './rts/framePacer.ts';
import { CAMERA_TILT, ORBIT_YAW_SPEED } from './three/cameraOrbit.ts';
import { setupRendererInput } from './renderer/input.ts';
import { renderFrame } from './renderer/frame.ts';
import {
  applyMapEditorTool,
  assignNationAt,
  eraseAt,
  paintTerrainAt,
  placeRepoAt,
} from './renderer/mapEditorTools.ts';
import { updateBreadcrumb, updateUnitTooltip } from './renderer/hudOverlays.ts';
import { handleRendererClick } from './renderer/click.ts';

// 3D tile overlays live in renderer/threeOverlays.ts (lazy, no-ops until WebGL).
import { threeOverlays } from './renderer/threeOverlays.ts';

type ThreeMapRendererType = import('./three/ThreeMapRenderer.ts').ThreeMapRenderer;
type LocalScene3DType = import('./three/LocalScene3D.ts').LocalScene3D;

export class Renderer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  state: GameState;

  cam: Camera = { x: 0, y: 0, cx: 0, cy: 0, zoom: 1, yaw: 0, pitch: CAMERA_TILT };
  isDragging = false;
  dragStart = { x: 0, y: 0 };
  camStart = { x: 0, y: 0 };

  hoveredHex: Axial | null = null;
  selectedUnit: Unit | null = null;
  selectedCity: City | null = null;
  unitTooltipEl: HTMLDivElement | null = null;
  actionMode: 'none' | 'move' | 'build' = 'none';
  showGrid = false;
  showDebug = false;
  fogEnabled = true;
  _cleanMode = false;
  _currentLod: 'low' | 'medium' | 'high' = 'medium';
  worldRenderMode: WorldRenderMode = 'flat';
  animTime = 0;
  /** Non-null = animTime pinned (deterministic golden captures, ?freeze=). */
  private _frozenAnimTime: number | null = null;
  /** Delta time in seconds from the RAF loop, passed to 3D per-frame animations. */
  _dt = 0;
  /** Pan keys currently held (RTS-style continuous scroll). */
  panDirs = new Set<'up' | 'down' | 'left' | 'right'>();
  /** Q/E orbit keys currently held (WebGL macro yaw). Independent of panDirs. */
  yawDirs = new Set<'ccw' | 'cw'>();
  /** Shift held while panning → faster scroll. */
  _panFast = false;
  /** Yaw/pitch captured at MMB-down so drag is absolute, not incremental. */
  _orbitStartYaw = 0;
  _orbitStartPitch = CAMERA_TILT;
  // Phase D: WebGL frame metrics
  private _frameTimeSum = 0;
  private _frameTimeCount = 0;
  private _frameTimeAvg = 0;
  private _totalFrameCount = 0;
  /** Idle-agent highlight: pulsing ring drawn for 1s after focusing an idle unit. */
  _idleHighlightCoord: Axial | null = null;
  /** Last frame's slots of units sharing a hex — drawing and clicks agree. */
  _stackOffsets: ReadonlyMap<string, StackOffset> = new Map();
  _idleHighlightTime = 0;
  _placingMode = false; // true when user is picking a hex on map

  /** Panel-driven city relocate (drag city on map; no full gestureMode fork). */
  _cityRelocateMode = false;
  _cityRelocatePanelRepoPath: string | null = null;
  draggedCity: City | null = null;
  dragCityRepoPath: string | null = null;
  dragStartPos: { x: number; y: number } | null = null;
  relocateDragActive = false;
  cityGhostScreenPos: { x: number; y: number } | null = null;

  private readonly _onCityRelocateKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !this._cityRelocateMode) return;
    e.preventDefault();
    this.setCityRelocateMode(false);
  };

  // ─── Map editor mode ─────────────────────────────────────────────────────
  // One mode for the whole map surface: move cities, paint terrain, align a
  // city to a nation, place a repo by hand or erase a hex. Replaces the
  // one-off "✥ move city" button of the construction panel.
  _mapEditorMode = false;
  _mapEditorTool: MapEditorTool = 'move';
  _mapEditorTerrain: Terrain = 'plains';
  _mapEditorNation: string | null = null;
  _mapEditorRepo: ScannedRepo | null = null;
  _mapEditorPainting = false;

  // ─── Fase 5: Spatial gesture state ────────────────────────────────────────
  gestureMode:
    'camera_pan' | 'camera_orbit' | 'unit_drag' | 'area_select' | 'box_select' | 'route' =
    'camera_pan';
  draggedUnit: Unit | null = null;
  routeFromCity: { tile: Tile; coord: Axial } | null = null;
  ghostScreenPos: { x: number; y: number } | null = null;
  areaStart: { x: number; y: number } | null = null; // screen coords
  areaEnd: { x: number; y: number } | null = null;

  private resizeObserver: ResizeObserver;
  hexR: HexRenderer;
  unitR: UnitRenderer;
  private minimapR: MinimapRenderer;
  localR: LocalRendererType | null = null; // Phase 6: RimWorld 2D view
  threeMap: ThreeMapRendererType | null = null;
  private threeContainer: HTMLElement | null = null;
  private threeLoadPromise: Promise<void> | null = null;
  // Phase A: 3D local view
  localScene3D: LocalScene3DType | null = null;
  localScene3DLoadPromise: Promise<void> | null = null;
  private localScene3DContainer: HTMLElement | null = null;
  _previousViewMode: 'macro' | 'local' | null = null; // Track view mode for transitions
  _localExitInProgress = false;
  // Callbacks for local view (applied lazily when localR is instantiated)
  localUnitHoverCb:
    | ((unit: import('./types.ts').LocalUnit | null, screenX: number, screenY: number) => void)
    | null = null;
  localWorkbenchClickCb:
    ((tile: import('./types.ts').LocalTile, screenX: number, screenY: number) => void) | null =
    null;
  localUnitClickCb:
    ((unit: import('./types.ts').LocalUnit, screenX: number, screenY: number) => void) | null =
    null;
  localNpcClickCb:
    ((npc: import('./types.ts').LocalNpc, screenX: number, screenY: number) => void) | null = null;
  localTileClickCb:
    | ((
        x: number,
        y: number,
        tile: import('./types.ts').LocalTile | null,
        screenX: number,
        screenY: number,
      ) => void)
    | null = null;
  // Phase 9: bubble layer callbacks
  localUnitRenderedCb:
    ((unit: import('./types.ts').LocalUnit, screenX: number, screenY: number) => void) | null =
    null;
  // Zone painting callback
  onZonePaintedCb:
    ((type: import('./types.ts').ZoneType, tiles: Array<{ x: number; y: number }>) => void) | null =
    null;
  // P4: drag-to-assign callback
  localDragAssignCb:
    ((unitId: string, workbenchTile: import('./types.ts').LocalTile) => void) | null = null;
  onExitLocalView: (() => void) | null = null;
  // Fires once per local-view entry, alongside the body.local-view class. Used
  // by the local chat to mount its feed; the exit hook tears it down.
  onEnterLocalView: (() => void) | null = null;
  _localRendererCtor: (new (canvas: HTMLCanvasElement) => LocalRendererType) | null = null;
  // One latch PER renderer. A single shared `localWorldId` was a race the 2D
  // path always won: LocalScene3D arrives via dynamic import, so frame 1 falls
  // through to the 2D renderer, which sets the latch — and by the time the 3D
  // scene exists the id already matches, so its setWorld() is never called and
  // it renders an empty scene forever.
  localWorldId2D: string | null = null;
  localWorldId3D: string | null = null;
  /** Cached tile list sorted by Y — recomputed only when tile count changes. */
  _tilesYSorted: Tile[] = [];
  _tilesYSortedSize = -1;

  onUnitSelect: ((unit: Unit | null) => void) | null = null;
  /** RTS layer: Shift+click on an agent toggles it in the multi-selection. */
  onUnitShiftClick: ((unit: Unit) => void) | null = null;
  /** RTS: Ctrl+drag box select. Ids nearest the drag start first; additive with Shift. */
  onUnitsBoxSelected: ((ids: string[], additive: boolean) => void) | null = null;
  onCitySelect: ((cityId: string) => void) | null = null;
  onTileInspect:
    ((cityName: string, coord: { q: number; r: number }, repoPath: string) => void) | null = null;
  onEnterLocal: ((repoId: string, rootPath: string) => void) | null = null; // Phase 6
  /** Click on empty hex while in placing mode. */
  onEmptyTileClick: ((coord: import('./hex.ts').Axial) => void) | null = null;
  // ─── Fase 5 callbacks ─────────────────────────────────────────────────────
  onSpatialGesture:
    ((directive: SpatialDirective, screenPos: { x: number; y: number }) => void) | null = null;
  onContextMenu:
    | ((items: ReturnType<typeof contextMenuForCity>, screenPos: { x: number; y: number }) => void)
    | null = null;
  // ─── Fase 9: Drag update callback (shows directive tooltip mid-drag) ───────
  onDragUpdate:
    | ((
        gesture: string,
        agentId: string,
        screenPos: { x: number; y: number },
        dropTarget?: { cityId?: string; cityName?: string; repoType?: string; testStatus?: string },
      ) => void)
    | null = null;

  constructor(canvas: HTMLCanvasElement, state: GameState) {
    this.canvas = canvas;
    this.canvas.tabIndex = 0;
    // Layer 3: explicit initial state for the localActive dataset.
    // render() will keep it in sync with state.viewMode; this just
    // makes the macro-view state observable on the canvas from frame 0.
    this.canvas.dataset['localActive'] = 'false';
    this.ctx = canvas.getContext('2d')!;
    this.state = state;
    this.hexR = new HexRenderer(this.ctx);
    this.unitR = new UnitRenderer(this.ctx, state);
    this.minimapR = new MinimapRenderer(state);

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(document.body);
    this.setupInput();
    document.addEventListener('keydown', this._onCityRelocateKeyDown);
  }

  /** Close a brush stroke so the whole drag is a single undo step. */
  endMapEditorStroke(): void {
    this._mapEditorPainting = false;
    endMapEditGroup();
  }

  clearCityRelocateDrag() {
    this.draggedCity = null;
    this.dragCityRepoPath = null;
    this.dragStartPos = null;
    this.relocateDragActive = false;
    this.cityGhostScreenPos = null;
  }

  async loadAssets() {
    await this.hexR.loadAssets();
  }

  /** Toggle global map between flat 2D hex and WebGL (hotkey 2).
   *  With iso25d retired, the toggle is the only fast way to flip
   *  between the two surviving world renderers. */
  toggleWorldRenderMode(): WorldRenderMode {
    const next: WorldRenderMode = this.worldRenderMode === 'webgl' ? 'flat' : 'webgl';
    void this.setWorldRenderMode(next);
    return next;
  }

  /** Cycle world render mode (hotkey 3). Currently the same as toggle. */
  cycleWorldRenderMode(): WorldRenderMode {
    return this.toggleWorldRenderMode();
  }

  async setWorldRenderMode(mode: WorldRenderMode): Promise<void> {
    if (mode === this.worldRenderMode && (mode !== 'webgl' || this.threeMap)) return;

    if (mode === 'webgl') {
      // Persist intent before the lazy Three.js import so hotkey 3 is
      // observable immediately; revert to flat below if init fails.
      persistRenderMode('webgl');
      try {
        await this.ensureThreeMap();
      } catch (err) {
        logger.error('[Renderer] WebGL init failed, falling back to flat', err);
        mode = 'flat';
      }
      if (mode === 'webgl' && this.threeMap) {
        this.worldRenderMode = 'webgl';
        persistRenderMode('webgl');
        this.threeMap.setActive(true);
        this.threeMap.resize();
        this.canvas.classList.add('webgl-overlay');
        return;
      }
      mode = 'flat';
    }

    this.worldRenderMode = mode;
    persistRenderMode(mode);
    this.threeMap?.setActive(false);
    this.localScene3D?.setActive(false); // Phase A: deactivate 3D local on flat
    this.canvas.classList.remove('webgl-overlay');
  }

  getWorldRenderMode(): WorldRenderMode {
    return this.worldRenderMode;
  }

  private async ensureThreeMap(): Promise<void> {
    if (this.threeMap) return;
    if (!this.threeLoadPromise) {
      this.threeLoadPromise = (async () => {
        this.threeContainer = this.threeContainer ?? document.getElementById('three-container');
        if (!this.threeContainer) {
          throw new Error('#three-container not found');
        }
        const [ThreeMapRenderer, popupMod, flashMod] = await Promise.all([
          loadThreeMapRenderer(),
          import('./three/TilePopup3D.ts'),
          import('./three/TileFlash3D.ts'),
        ]);
        threeOverlays.tilePopup = popupMod;
        threeOverlays.tileFlash = flashMod;
        this.threeMap = new ThreeMapRenderer(this.threeContainer);
      })();
    }
    try {
      await this.threeLoadPromise;
    } catch (err) {
      this.threeLoadPromise = null;
      throw err;
    }
    if (!this.threeMap) {
      throw new Error('ThreeMapRenderer failed to initialize');
    }
  }

  /** Phase A: lazily instantiate the 3D local scene (weak x2 fallback to 2D). */
  async ensureLocalScene3D(): Promise<void> {
    if (this.localScene3D) return;
    if (!this.localScene3DLoadPromise) {
      this.localScene3DLoadPromise = (async () => {
        this.localScene3DContainer =
          document.getElementById('local-scene-container') ??
          document.getElementById('three-container');
        if (!this.localScene3DContainer) {
          throw new Error('#local-scene-container or #three-container not found');
        }
        const LocalScene3D = await loadLocalScene3D();
        this.localScene3D = new LocalScene3D(this.localScene3DContainer);
        // Wire callbacks (same as LocalRenderer wiring above)
        this.localScene3D.callbacks.onTileClick = (x, y, tile, sx, sy) =>
          this.localTileClickCb?.(x, y, tile, sx, sy);
        this.localScene3D.callbacks.onLocalUnitClick = this.localUnitClickCb;
        this.localScene3D.callbacks.onWorkbenchClick = this.localWorkbenchClickCb;
        this.localScene3D.callbacks.onLocalUnitHover = (unit, sx, sy) =>
          this.localUnitHoverCb?.(unit, sx, sy);
        this.localScene3D.callbacks.onNpcClick = this.localNpcClickCb;
        this.localScene3D.callbacks.onUnitRendered = (unit, sx, sy) =>
          this.localUnitRenderedCb?.(unit, sx, sy);
        this.localScene3D.callbacks.onDragAssign = (unitId, tile) =>
          this.localDragAssignCb?.(unitId, tile);
        this.localScene3D.callbacks.onRequestExit = () => this.state.enterMacroView();
      })();
    }
    try {
      await this.localScene3DLoadPromise;
    } catch (err) {
      this.localScene3DLoadPromise = null;
      throw err;
    }
  }

  /** Apply saved URL/localStorage mode after construction. */
  async applyInitialRenderMode(mode: WorldRenderMode): Promise<void> {
    await this.setWorldRenderMode(mode);
  }

  /** Center macro camera on world tile bounds (fallback when no capital). */
  focusOnWorldBounds(): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const tile of this.state.world.tiles.values()) {
      const pos = axialToPixel(tile.coord, HEX_SIZE);
      minX = Math.min(minX, pos.x);
      maxX = Math.max(maxX, pos.x);
      minY = Math.min(minY, pos.y);
      maxY = Math.max(maxY, pos.y);
    }
    if (!Number.isFinite(minX)) return;
    this.cam.x = (minX + maxX) / 2;
    this.cam.y = (minY + maxY) / 2;
  }

  /** Center macro camera on an axial hex (works before WebGL is loaded).
   *
   *  One formula for both modes: axialToWorld3D() is axialToPixel() with
   *  y→z, so 2D map space and 3D world XZ are numerically identical and
   *  syncCamera() consumes cam.x/y directly as the 3D look-at target.
   *  (The old WebGL branch projected through the not-yet-synced three
   *  camera at boot — w≈0 → NaN — and poisoned cam.x/y permanently.) */
  focusOnCoord(coord: import('./hex.ts').Axial): void {
    const pos = axialToPixel(coord, HEX_SIZE);
    this.cam.x = pos.x;
    this.cam.y = pos.y;
  }

  /** Flash a pulsing ring on a tile for 1s (idle-agent finder highlight). */
  flashIdleHighlight(coord: import('./hex.ts').Axial): void {
    this._idleHighlightCoord = coord;
    this._idleHighlightTime = 1.0; // 1 second
    // In 3D mode, also fire the existing tile-flash system
    if (this.worldRenderMode === 'webgl') {
      const tile = this.state.world.tiles.get(tileKey(coord));
      const elev = tile ? terrainElevation(tile.terrain) : 0;
      threeOverlays.tileFlash?.flashTile(coord.q, coord.r, elev);
    }
  }

  pickAxial(wx: number, wy: number): Axial {
    if (this.worldRenderMode === 'webgl' && this.threeMap) {
      const picked = this.threeMap.pickAxial(wx, wy);
      if (picked) return picked;
    }
    return worldToAxial(wx, wy, HEX_SIZE, this.cam);
  }

  /** The unit a pointer at (wx, wy) on `coord` means — clicks, drags, menu and
   *  tooltip alike: the nearest one standing there, or null when the city at
   *  the hex centre is nearer (unitStack.ts). */
  unitAtPoint(coord: Axial, wx: number, wy: number): Unit | null {
    const key = tileKey(coord);
    const here = this.state.world.units.filter((u) => !u.hidden && tileKey(u.coord) === key);
    const cityHere = !!this.state.world.tiles.get(key)?.city;
    if (here.length === 0) return null;
    if (here.length === 1 && !cityHere) return here[0]!;
    let point: { x: number; y: number } | null;
    if (this.worldRenderMode === 'webgl' && this.threeMap) {
      point = this.threeMap.pickMapPoint(wx, wy);
    } else {
      const map = screenToWorld(this.cam, wx, wy);
      point = { x: map.wx, y: map.wy };
    }
    if (!point) return here[0]!;
    return pickOnHex(point, coord, here, this._stackOffsets, cityHere, HEX_SIZE);
  }

  tilePixelPos(coord: Axial, _tile?: Tile | null): { x: number; y: number } {
    if (this.worldRenderMode === 'webgl' && this.threeMap) {
      return this.threeMap.projectTileCenter(coord, this.state, this.cam);
    }
    return axialToPixel(coord, HEX_SIZE);
  }

  drawHexHighlight(coord: Axial, color: string, lw: number): void {
    if (this.worldRenderMode === 'webgl' && this.threeMap) {
      const corners = this.threeMap.projectHexOutline(coord, this.state, this.cam);
      const { ctx } = this;
      ctx.beginPath();
      corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
      ctx.closePath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw / this.cam.zoom;
      ctx.stroke();
      return;
    }
    this.hexR.drawHexOutline(coord, color, lw);
  }

  async preloadLocalRenderer() {
    if (this._localRendererCtor) return;
    const mod = await import('./localRenderer.ts');
    this._localRendererCtor = mod.LocalRenderer;
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || window.innerWidth));
    const h = Math.max(1, Math.round(rect.height || window.innerHeight));
    this.canvas.width = w;
    this.canvas.height = h;
    this.cam.cx = w / 2;
    this.cam.cy = h / 2;
    this.threeMap?.resize();
  }

  private setupInput() {
    return setupRendererInput(this);
  }

  wasDrag(e: MouseEvent): boolean {
    return Math.abs(e.clientX - this.dragStart.x) > 4 || Math.abs(e.clientY - this.dragStart.y) > 4;
  }

  /** Middle-mouse orbit around the look-at. WebGL macro only; yaw persists. */
  beginCameraOrbit(e: MouseEvent): void {
    if (this.worldRenderMode !== 'webgl') return;
    this.gestureMode = 'camera_orbit';
    this.isDragging = false;
    this.draggedUnit = null;
    this.dragStart = { x: e.clientX, y: e.clientY };
    this._orbitStartYaw = this.cam.yaw ?? 0;
    this._orbitStartPitch = this.cam.pitch ?? CAMERA_TILT;
    this.canvas.style.cursor = 'grabbing';
  }

  endCameraOrbit(e?: MouseEvent): void {
    if (this.gestureMode !== 'camera_orbit') return;
    this.gestureMode = 'camera_pan';
    this.isDragging = false;
    if (e) {
      const rect = this.canvas.getBoundingClientRect();
      this.applyIdleCursor(e.clientX - rect.left, e.clientY - rect.top);
    } else {
      this.canvas.style.cursor = 'default';
    }
  }

  private getTileAt(wx: number, wy: number) {
    const coord = this.pickAxial(wx, wy);
    return this.state.world.tiles.get(tileKey(coord)) ?? null;
  }

  getCityAtScreen(wx: number, wy: number): City | null {
    const exact = this.getTileAt(wx, wy)?.city ?? null;
    if (exact) return exact;

    const { wx: worldX, wy: worldY } = screenToWorld(this.cam, wx, wy);
    const threshold = HEX_SIZE * 0.95;

    let best: City | null = null;
    let bestDistance = Infinity;
    for (const city of this.state.world.cities) {
      const tile = this.state.world.tiles.get(tileKey(city.coord));
      const pos = this.tilePixelPos(city.coord, tile);
      const distance = Math.hypot(worldX - pos.x, worldY - pos.y);
      if (distance <= threshold && distance < bestDistance) {
        best = city;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Cursor when not actively grabbing/panning (respects placing + city relocate modes). */
  applyIdleCursor(wx: number, wy: number) {
    if (this._placingMode || this._cityRelocateMode || this._mapEditorMode) {
      this.canvas.style.cursor = 'crosshair';
      return;
    }
    this.canvas.style.cursor = this.getTileAt(wx, wy) ? 'pointer' : 'default';
  }

  private syncChromeCursor() {
    if (this._placingMode || this._cityRelocateMode || this._mapEditorMode) {
      this.canvas.style.cursor = 'crosshair';
    } else {
      this.canvas.style.cursor = 'default';
    }
  }

  handleClick(e: MouseEvent) {
    return handleRendererClick(this, e);
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getCamera(): { x: number; y: number; zoom: number; yaw: number; pitch: number } {
    return {
      x: this.cam.x,
      y: this.cam.y,
      zoom: this.cam.zoom,
      yaw: this.cam.yaw ?? 0,
      pitch: this.cam.pitch ?? CAMERA_TILT,
    };
  }

  centerOn(coord: import('./hex.ts').Axial) {
    this.focusOnCoord(coord);
  }

  /**
   * Set the camera to an explicit (x, y, zoom). Used by the visual
   * regression script (scripts/screenshot-3d-audit.mjs) and e2e specs
   * to take screenshots from a known viewpoint. The URL parser in
   * applyInitialRenderMode() routes ?cam=x,y,zoom to this.
   */
  setCamera(x: number, y: number, zoom: number): void {
    this.cam.x = x;
    this.cam.y = y;
    this.cam.zoom = zoom;
  }

  /**
   * Parse a `?cam=x,y,zoom` URL fragment and apply it to the camera.
   * No-op if the param is absent or malformed. Used by the visual
   * regression script for reproducible viewpoints.
   */
  applyCameraFromUrl(): void {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('cam');
    if (raw) {
      const parts = raw.split(',');
      if (parts[0] === 'auto') {
        // `?cam=auto,<zoom>` keeps the app's own (deterministic) centering
        // and overrides only the zoom — the golden captures use this so
        // they don't need to know the world centroid for a given seed.
        const zoom = Number(parts[1]);
        if (Number.isFinite(zoom) && zoom > 0) {
          this.setCamera(this.cam.x, this.cam.y, zoom);
        }
      } else {
        const nums = parts.map((s) => Number(s.trim()));
        const x = nums[0];
        const y = nums[1];
        const zoom = nums[2];
        if (
          x !== undefined &&
          y !== undefined &&
          zoom !== undefined &&
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          Number.isFinite(zoom) &&
          zoom > 0
        ) {
          this.setCamera(x, y, zoom);
        }
      }
    }
    // `?freeze=<seconds>` pins animTime to a constant. Without it, the
    // SHA-exact golden comparison depends on capture-timing jitter:
    // shoreline pulse, sun arc, and territory shimmer all read animTime.
    const freezeRaw = params.get('freeze');
    if (freezeRaw !== null) {
      const t = Number(freezeRaw);
      this._frozenAnimTime = Number.isFinite(t) && t >= 0 ? t : 0;
      this.animTime = this._frozenAnimTime;
    }
  }

  panTo(worldX: number, worldY: number) {
    this.cam.x = worldX;
    this.cam.y = worldY;
  }

  private rafId = 0;

  stop() {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    document.removeEventListener('keydown', this._onCityRelocateKeyDown);
    this.threeMap?.dispose();
    this.threeMap = null;
  }

  /** True when the WebGL terrain atlas finished loading (capture scripts). */
  isTerrainAtlasReady(): boolean {
    return this.threeMap?.isAtlasReady() ?? false;
  }

  /** Shadow-pipeline introspection (capture scripts / debugging). */
  getShadowDebug(): ReturnType<ThreeMapRendererType['getShadowDebug']> | null {
    return this.threeMap?.getShadowDebug() ?? null;
  }

  /** Post-processing toggle passthrough (QA / capture scripts). */
  setPostFxEnabled(enabled: boolean): void {
    this.threeMap?.setPostFxEnabled(enabled);
  }

  isPostFxEnabled(): boolean {
    return this.threeMap?.isPostFxEnabled() ?? false;
  }

  /** Phase D: WebGL frame metrics for observability panel. */
  getWebGLMetrics(): { frameTimeAvg: number; frameCount: number; dirtyRatePct: number } | null {
    if (this.worldRenderMode !== 'webgl') return null;
    return {
      frameTimeAvg: this._frameTimeAvg,
      frameCount: this._totalFrameCount,
      dirtyRatePct: this.threeMap?.getDirtyRatePct() ?? 0,
    };
  }

  /**
   * RTS-style continuous camera pan driven by held keys (arrows/WASD).
   * Speed is screen-space px/s at zoom=1 so the visible scroll rate is
   * constant regardless of zoom; diagonals are normalized so moving
   * diagonally isn't ~41% faster than straight (AoE/StarCraft behavior).
   */
  private applyKeyboardPan(dt: number): void {
    if (this.panDirs.size === 0) return;
    const baseSpeed = 520; // px/s at zoom=1
    const speed = this._panFast ? baseSpeed * 1.8 : baseSpeed;
    let dx = 0;
    let dy = 0;
    if (this.panDirs.has('left')) dx -= 1;
    if (this.panDirs.has('right')) dx += 1;
    if (this.panDirs.has('up')) dy -= 1;
    if (this.panDirs.has('down')) dy += 1;
    if (dx !== 0 && dy !== 0) {
      const inv = Math.SQRT1_2;
      dx *= inv;
      dy *= inv;
    }
    const px = dx * speed * dt;
    const py = dy * speed * dt;
    if (this.state.viewMode === 'local') {
      this.localR?.panBy(px, py);
    } else {
      this.cam.x += px / this.cam.zoom;
      this.cam.y += py / this.cam.zoom;
    }
  }

  /**
   * Continuous yaw while Q/E are held. Independent of WASD pan: both can
   * run in the same frame. WebGL macro only; yaw is not reset on keyup.
   */
  private applyKeyboardOrbit(dt: number): void {
    if (this.yawDirs.size === 0) return;
    if (this.worldRenderMode !== 'webgl') return;
    if (this.state.viewMode === 'local') return;
    let dyaw = 0;
    if (this.yawDirs.has('ccw')) dyaw += 1;
    if (this.yawDirs.has('cw')) dyaw -= 1;
    if (dyaw === 0) return;
    this.cam.yaw = (this.cam.yaw ?? 0) + dyaw * ORBIT_YAW_SPEED * dt;
  }

  /**
   * Incremental render (RTS hito 3). In measure mode by default: every frame
   * is still drawn, but the pacer counts the ones it would skip. `?pacer=on`
   * (or localStorage `repociv.pacer=on`) turns skipping on.
   */
  readonly pacer = new FramePacer();
  private lastCamSig = '';

  private pacerDirtyCheck(now: number): void {
    const sig = cameraSignature(this.cam);
    if (sig !== this.lastCamSig) {
      this.lastCamSig = sig;
      this.pacer.markDirty('camera', now);
    }
    if (this.state.viewMode === 'local') {
      this.pacer.markDirty('local', now);
      return;
    }
    if (this.draggedUnit || this.draggedCity || this.areaStart) {
      this.pacer.markDirty('drag', now);
      return;
    }
    if (this.minimapR.hasLivePings(now)) {
      this.pacer.markDirty('ping', now);
      return;
    }
    for (const u of this.state.world.units) {
      if (u.state === 'moving') {
        this.pacer.markDirty('moving', now);
        return;
      }
    }
  }

  private installPacerHooks(): void {
    let mode: string | null;
    try {
      mode =
        new URLSearchParams(window.location.search).get('pacer') ??
        window.localStorage?.getItem('repociv.pacer') ??
        null;
    } catch {
      mode = null;
    }
    this.pacer.enabled = mode === 'on';
    const poke = (reason: string) => () => this.pacer.markDirty(reason, performance.now());
    for (const evt of ['mousemove', 'mousedown', 'mouseup', 'wheel'] as const) {
      this.canvas.addEventListener(evt, poke('input'), { passive: true });
    }
    window.addEventListener('keydown', poke('input'));
    window.addEventListener('resize', poke('resize'));
    this.state.subscribe(poke('state'));
    subscribeLayers(poke('layers'));
  }

  start() {
    this.installPacerHooks();
    let lastTime = performance.now();
    const loop = (now: number) => {
      const frameStart = performance.now();
      const dt = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;
      this._dt = dt;
      this.applyKeyboardPan(dt);
      this.applyKeyboardOrbit(dt);
      if (this._frozenAnimTime === null) {
        this.animTime += dt;
      } else {
        this.animTime = this._frozenAnimTime;
      }
      this.pacerDirtyCheck(now);
      if (!this.pacer.shouldRender(now)) {
        this.rafId = requestAnimationFrame(loop);
        return;
      }
      this.render();
      this.minimapR.draw(this.cam, this.canvas, this.fogEnabled);
      // Phase D: track frame time and dirty rate
      if (this.worldRenderMode === 'webgl') {
        const frameMs = performance.now() - frameStart;
        this._frameTimeSum += frameMs;
        this._frameTimeCount++;
        this._totalFrameCount++;
        // Rolling average every 60 frames
        if (this._frameTimeCount >= 60) {
          this._frameTimeAvg = Math.round((this._frameTimeSum / this._frameTimeCount) * 100) / 100;
          this._frameTimeSum = 0;
          this._frameTimeCount = 0;
        }
        // Reset rolling window every 600 frames (~10s)
        if (this._totalFrameCount >= 600) {
          this._totalFrameCount = 0;
        }
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  screenOverlayState(): ScreenOverlayState {
    return {
      ctx: this.ctx,
      canvas: this.canvas,
      cam: this.cam,
      animTime: this.animTime,
      draggedUnit: this.draggedUnit,
      ghostScreenPos: this.ghostScreenPos,
      draggedCity: this.draggedCity,
      cityGhostScreenPos: this.cityGhostScreenPos,
      relocateDragActive: this.relocateDragActive,
      areaStart: this.areaStart,
      areaEnd: this.areaEnd,
      hoveredHex: this.hoveredHex,
      tiles: this.state.world.tiles,
      tilePixelPos: (coord, tile) => this.tilePixelPos(coord, tile),
      canRelocateTo: (hex) =>
        this.draggedCity ? canRelocateCityTo(this.state.world, this.draggedCity, hex) : false,
    };
  }

  private render() {
    return renderFrame(this);
  }

  // ─── Public actions ───────────────────────────────────────────────────────
  setActionMode(mode: 'none' | 'move' | 'build') {
    this.actionMode = mode;
    const btnMove = document.getElementById('btn-move');
    const btnBuild = document.getElementById('btn-build');
    if (btnMove) btnMove.dataset['active'] = mode === 'move' ? 'true' : 'false';
    if (btnBuild) btnBuild.dataset['active'] = mode === 'build' ? 'true' : 'false';
  }

  /** Enter/exit placing mode: user clicks empty hex to pick a coordinate. */
  setPlacingMode(active: boolean) {
    if (active) {
      this._cityRelocateMode = false;
      this._cityRelocatePanelRepoPath = null;
      this.clearCityRelocateDrag();
    }
    this._placingMode = active;
    this.syncChromeCursor();
  }
  getPlacingMode(): boolean {
    return this._placingMode;
  }

  /** Enable/disable relocate-by-drag from construction panel (optional repo path from ✥). */
  setCityRelocateMode(active: boolean, panelRepoPath?: string | null) {
    if (active) {
      this._placingMode = false;
    }
    this._cityRelocateMode = active;
    this._cityRelocatePanelRepoPath = panelRepoPath ?? null;
    if (!active) this.clearCityRelocateDrag();
    // The map editor owns the relocate drag while it is open: closing the
    // construction panel must not silently disable the editor's move tool.
    if (this._mapEditorMode) this.applyMapEditorTool();
    this.syncChromeCursor();
  }

  // ─── Map editor ───────────────────────────────────────────────────────────
  /** Enter/exit the map editor. */
  setMapEditorMode(active: boolean): void {
    this._mapEditorMode = active;
    if (!active) {
      this.endMapEditorStroke();
      this._cityRelocateMode = false;
      this._cityRelocatePanelRepoPath = null;
      this.clearCityRelocateDrag();
    } else {
      this.applyMapEditorTool();
    }
    this.syncChromeCursor();
  }

  getMapEditorMode(): boolean {
    return this._mapEditorMode;
  }

  setMapEditorTool(tool: MapEditorTool): void {
    this._mapEditorTool = tool;
    this.endMapEditorStroke();
    this.applyMapEditorTool();
    this.syncChromeCursor();
  }

  getMapEditorTool(): MapEditorTool {
    return this._mapEditorTool;
  }

  setMapEditorTerrain(terrain: Terrain): void {
    this._mapEditorTerrain = terrain;
  }

  setMapEditorNation(nationId: string | null): void {
    this._mapEditorNation = nationId;
  }

  setMapEditorRepo(repo: ScannedRepo | null): void {
    this._mapEditorRepo = repo;
  }

  // ─── Map editor history ───────────────────────────────────────────────────
  /** Undo the last edit the editor stacked. Returns its label, or null. */
  undoLastMapEdit(): string | null {
    const label = undoMapEdit();
    if (!label) return null;
    this.afterMapEditHistoryChange();
    return label;
  }

  /** Redo the last undone edit. Returns its label, or null. */
  redoLastMapEdit(): string | null {
    const label = redoMapEdit();
    if (!label) return null;
    this.afterMapEditHistoryChange();
    return label;
  }

  /** Session state that follows any undo/redo: routes, paint and panels. */
  private afterMapEditHistoryChange(): void {
    invalidatePathCache();
    applyNationsToWorld(this.state.world);
    refreshCityList();
    this.state.notifyUpdate();
  }

  /** The "move" tool reuses the city relocate machinery (drag + validation). */
  private applyMapEditorTool(): void {
    return applyMapEditorTool(this);
  }

  /** Paint the active terrain on a hex. */
  paintTerrainAt(coord: Axial): void {
    return paintTerrainAt(this, coord);
  }

  /** Align the city under the cursor to the active nation. */
  assignNationAt(coord: Axial): void {
    return assignNationAt(this, coord);
  }

  /** Erase a hex, or take the city standing on it off the map. */
  eraseAt(coord: Axial): void {
    return eraseAt(this, coord);
  }

  /** Place the selected repo on a free hex. */
  placeRepoAt(coord: Axial): void {
    return placeRepoAt(this, coord);
  }

  getCityRelocateMode(): boolean {
    return this._cityRelocateMode;
  }

  sleepSelectedUnit() {
    if (this.selectedUnit) this.state.setUnitState(this.selectedUnit.id, 'sleeping');
  }

  toggleGrid() {
    this.showGrid = !this.showGrid;
  }
  toggleDebug() {
    this.showDebug = !this.showDebug;
  }
  toggleFog() {
    this.fogEnabled = !this.fogEnabled;
  }

  /** Toggle clean map mode (reduces visual noise). */
  setCleanMode(active: boolean) {
    this._cleanMode = active;
    if (this.localR) {
      this.localR.setCleanMode(active);
    }
  }
  isCleanMode(): boolean {
    return this._cleanMode;
  }

  /** Toggle workbench file-name labels overlay in local view. */
  toggleWorkbenchLabels(): boolean {
    return this.localR?.toggleWorkbenchLabels() ?? false;
  }
  isWorkbenchLabelsVisible(): boolean {
    return this.localR?.isWorkbenchLabelsVisible() ?? false;
  }

  /** Toggle RimWorld-style debug overlay in local view. */
  toggleLocalDebugOverlay(): boolean {
    return this.localR?.toggleDebugOverlay() ?? false;
  }
  isLocalDebugOverlay(): boolean {
    return this.localR?.isDebugOverlay() ?? false;
  }

  /** Smoothly pan the local-view camera to center on a grid coordinate. */
  animateCameraToGrid(gridX: number, gridY: number, duration = 400): void {
    this.localR?.animateCameraToGrid(gridX, gridY, duration);
  }

  private _lastLod: 'low' | 'medium' | 'high' = 'medium';

  /** Compute current zoom-based LOD level with hysteresis to avoid thrashing. */
  calcLod(): 'low' | 'medium' | 'high' {
    const webgl = this.worldRenderMode === 'webgl';
    // Hysteresis: different thresholds for zooming in vs out
    if (this._lastLod === 'low') {
      if (this.cam.zoom >= (webgl ? 0.55 : 0.55)) {
        this._lastLod = 'medium';
        return 'medium';
      }
      return 'low';
    }
    if (this._lastLod === 'medium') {
      if (this.cam.zoom < (webgl ? 0.45 : 0.45)) {
        this._lastLod = 'low';
        return 'low';
      }
      if (this.cam.zoom >= (webgl ? 1.05 : 1.25)) {
        this._lastLod = 'high';
        return 'high';
      }
      return 'medium';
    }
    // high
    if (this.cam.zoom < (webgl ? 0.95 : 1.15)) {
      this._lastLod = 'medium';
      return 'medium';
    }
    return 'high';
  }

  /** Update breadcrumb for current selection. */
  updateBreadcrumb(unit: Unit | null, city: City | null) {
    return updateBreadcrumb(this, unit, city);
  }

  selectUnit(unit: Unit | null) {
    this.selectedUnit = unit;
    if (unit) this.selectedCity = null;
  }

  /** RTS layer: flash an expanding ring on the minimap at an axial hex. */
  pingMinimap(coord: import('./hex.ts').Axial, color?: string): void {
    this.minimapR.ping(coord, color);
  }

  /** RTS layer: hooks the unit renderer reads to draw selection rings and group badges. */
  setRtsOverlay(
    selected: (id: string) => boolean,
    groups: (id: string) => readonly number[],
  ): void {
    this.unitR.rtsSelected = selected;
    this.unitR.rtsGroups = groups;
  }

  // Kept for minimap wiring (main.ts uses Renderer.minimapClick)
  minimapClick(mx: number, my: number) {
    this.minimapR.click(mx, my, this.cam);
  }

  // Kept for minimap compatibility
  drawMinimap() {
    this.minimapR.draw(this.cam, this.canvas, this.fogEnabled);
  }

  /** Map shows up to 5 active ephemeral children per parent; rest aggregated as +N badge. */
  _shouldDrawEphemeralOnMap(unit: Unit): boolean {
    if (!unit.ephemeral || !unit.parentUnitId) return true;
    const siblings = this.state
      .getChildrenOfUnit(unit.parentUnitId)
      .filter((c) => c.ephemeral && c.state !== 'sleeping');
    const idx = siblings.findIndex((c) => c.id === unit.id);
    return idx >= 0 && idx < 5;
  }

  updateUnitTooltip(clientX: number, clientY: number) {
    return updateUnitTooltip(this, clientX, clientY);
  }

  getNeighbors(coord: Axial): Tile[] {
    const neighbors: Tile[] = [];
    const dirs = [
      { q: +1, r: 0 },
      { q: +1, r: -1 },
      { q: 0, r: -1 },
      { q: -1, r: 0 },
      { q: -1, r: +1 },
      { q: 0, r: +1 },
    ];
    for (const d of dirs) {
      const key = tileKey({ q: coord.q + d.q, r: coord.r + d.r });
      const t = this.state.world.tiles.get(key);
      if (t) neighbors.push(t);
    }
    return neighbors;
  }

  /** Hit-test for wonder sprite under screen point. */
  hitWonderAt(screenX: number, screenY: number): string | null {
    const capital = this.state.getCapital();
    if (!capital || !capital.wonders) return null;
    const capitalTile = this.state.world.tiles.get(tileKey(capital.coord));
    const pos = this.tilePixelPos(capital.coord, capitalTile);
    const cam = this.cam;
    const sx = cam.cx + (pos.x - cam.x) * cam.zoom;
    const sy = cam.cy + (pos.y - cam.y) * cam.zoom;
    const R = 9 * cam.zoom;
    for (let i = 0; i < Math.min(capital.wonders.length, 2); i++) {
      const offX = (i === 0 ? -1 : 1) * HEX_SIZE * 0.55 * cam.zoom;
      const offY = -HEX_SIZE * 0.5 * cam.zoom;
      const wx = sx + offX;
      const wy = sy + offY;
      const dx = screenX - wx;
      const dy = screenY - wy;
      if (dx * dx + dy * dy <= (R + 6) * (R + 6)) {
        return capital.wonders[i]!.wonderType ?? null;
      }
    }
    return null;
  }
}
