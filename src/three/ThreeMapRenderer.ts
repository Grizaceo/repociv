// ─── WebGL map facade: renderer loop, camera sync, resize, picking ───────────
import {
  ACESFilmicToneMapping,
  PCFShadowMap,
  WebGLRenderer,
  PerspectiveCamera,
  Vector3,
  type Scene,
  type Camera as ThreeCamera,
} from 'three';
import { type Camera as MapCamera } from '../hex.ts';
import { type Axial } from '../hex.ts';
import { type GameState } from '../game.ts';
import { terrainElevation } from '../isoHex.ts';
import { tileKey, type Terrain } from '../types.ts';
import { HEX_SIZE } from '../constants.ts';
import { territoryColorFor } from '../nations.ts';
import {
  createHexWorldScene,
  updateHexWorldScene,
  disposeHexWorldScene,
  getTerrainMesh,
  isTerrainAtlasReady,
  type HexSceneRenderOptions,
} from './HexWorldScene.ts';
import { HexPicker } from './HexPicker.ts';
import { areMountainPropsReady } from './MountainProps3D.ts';
import { areUnitsAnimating } from './UnitMesh3D.ts';
import { unitPropsSignature } from './UnitProps3D.ts';
import { areResourcePropsReady } from './ResourceProps3D.ts';
import { areForestPropsReady } from './ForestProps3D.ts';
import { areCityPropsReady } from './CityProps3D.ts';
import { isTerrainScatterReady } from './TerrainScatter3D.ts';
import { areWonderGlbPropsReady } from './WonderProps3D.ts';
import { familyBuildingsSignature } from './FamilyBuildings3D.ts';
import { areRiverBridgesReady } from './Rivers3D.ts';
import { PostFX3D } from './PostFX3D.ts';
import { resolveInitialPostFx, persistPostFx } from './renderMode.ts';
import { axialToWorld3D, hexCornerAngle3D } from './axialToWorld3D.ts';
import { initLabelRenderer, renderLabels, disposeLabels } from './MapLabels3D.ts';
import { updateSkyDome } from './SkyDome3D.ts';
import { SKY_TOP } from './terrainShader.ts';
import { CAMERA_BASE_DISTANCE, CAMERA_TILT, orbitOffset } from './cameraOrbit.ts';

const CAMERA_FOV = 42;
const SHADOW_REFRESH_FRAMES = 30;

export class ThreeMapRenderer {
  private container: HTMLElement;
  private renderer: WebGLRenderer;
  private scene: Scene;
  private camera: PerspectiveCamera;
  private picker = new HexPicker();
  private target = new Vector3();
  private cornerWorld = new Vector3();
  private resizeObserver: ResizeObserver;
  private width = 1;
  private height = 1;
  private lastTileSignature = '';
  // Camera micro-pan: when a unit is moving, the camera yaws ~5° toward
  // the active unit. After movement stops, it returns over 400ms.
  // This offset is additive on top of the user's persistent cam.yaw —
  // it must never write cam.yaw or reset the orbit the player set.
  private _panYaw = 0; // current yaw offset in radians
  private _panReturnTimer = 0; // seconds remaining on the return-to-center tween
  // Dirty-rate telemetry: % of frames that triggered the heavy rebuilds.
  // Idle should sit near 0% — anything above ~5% means the signature has
  // a false positive (some input flapping per frame).
  private _dirtyFrames = 0;
  private _windowFrames = 0;
  private _dirtyRatePct = 0;
  private _frame = 0;
  // Post-processing (vignette + warm grade + bloom). null = plain render.
  private postFx: PostFX3D | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // Filmic curve gives the warm, slightly compressed highlights of the
    // Civ V palette; the linear default read flat and pastel. The sky dome
    // is a raw ShaderMaterial (not tone-mapped) but FogExp2 converges
    // distant tiles to the horizon colour, so the seam stays coherent.
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.22;
    // Soft sun shadows — props anchor to the ground the way Civ V's do.
    // One directional 4k map over the whole world; texel ≈ 1.4 world units,
    // which reads as a soft blob, exactly the target.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    // The sun never moves, so render() asks for a new shadow map only when a
    // caster did.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setClearColor(SKY_TOP.getHex(), 1);
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';

    initLabelRenderer(container);

    this.scene = createHexWorldScene();
    this.camera = new PerspectiveCamera(CAMERA_FOV, 1, 0.1, 4000);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.handleResize();

    if (resolveInitialPostFx()) {
      this.setPostFxEnabled(true, { persist: false });
    }
  }

  /** Toggle the post-processing chain at runtime. */
  setPostFxEnabled(enabled: boolean, opts: { persist?: boolean } = {}): void {
    if (enabled === (this.postFx !== null)) return;
    if (enabled) {
      this.postFx = new PostFX3D(this.renderer, this.scene, this.camera, this.width, this.height);
    } else {
      this.postFx?.dispose();
      this.postFx = null;
    }
    if (opts.persist !== false) persistPostFx(enabled);
  }

  isPostFxEnabled(): boolean {
    return this.postFx !== null;
  }

  private handleResize(): void {
    let rect = this.container.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) {
      const app = document.getElementById('app');
      rect = app?.getBoundingClientRect() ?? rect;
    }
    if (rect.width < 8 || rect.height < 8) {
      this.width = Math.max(1, window.innerWidth);
      this.height = Math.max(1, window.innerHeight);
    } else {
      this.width = Math.max(1, rect.width);
      this.height = Math.max(1, rect.height);
    }
    this.renderer.setSize(this.width, this.height, false);
    this.postFx?.setSize(this.width, this.height);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
  }

  /** Sync perspective Civ camera with 2D map Camera struct.
   *  User orbit (cam.yaw / cam.pitch) is persistent; micro-pan yaw is additive. */
  syncCamera(cam: MapCamera): void {
    this.target.set(cam.x, 0, cam.y);
    const dist = CAMERA_BASE_DISTANCE / cam.zoom;
    const yaw = (cam.yaw ?? 0) + this._panYaw;
    const pitch = cam.pitch ?? CAMERA_TILT;
    const off = orbitOffset(dist, yaw, pitch);
    this.camera.position.set(this.target.x + off.x, this.target.y + off.y, this.target.z + off.z);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  render(state: GameState, cam: MapCamera, opts: HexSceneRenderOptions): void {
    // ── Camera micro-pan: yaw ~5° toward the active moving unit ──────────
    // When a unit is moving, pan the camera toward it. After movement
    // stops, the pan returns to 0 over 400ms. Frozen dt=0 keeps goldens
    // stable (pan freezes at its current value).
    const PAN_MAX_YAW = 5 * (Math.PI / 180); // 5° in radians
    const PAN_RETURN_DURATION = 0.4; // 400ms
    const movingUnit = state.world.units.find((u) => u.state === 'moving');
    if (movingUnit && opts.dt > 0) {
      // Pan toward the moving unit's position relative to the camera target.
      const unitTile = state.world.tiles.get(tileKey(movingUnit.coord));
      const elev = unitTile ? terrainElevation(unitTile.terrain) : 0;
      const unitWorld = axialToWorld3D(movingUnit.coord.q, movingUnit.coord.r, elev);
      const dx = unitWorld.x - cam.x;
      const dz = unitWorld.z - cam.y;
      const angle = Math.atan2(dz, dx);
      // Blend toward the target yaw (not instant — smooth ease over ~200ms).
      const targetYaw = Math.sign(angle) * Math.min(Math.abs(angle) * 0.15, PAN_MAX_YAW);
      this._panYaw += (targetYaw - this._panYaw) * Math.min(1, opts.dt * 5);
      this._panReturnTimer = PAN_RETURN_DURATION;
    } else if (this._panReturnTimer > 0 && opts.dt > 0) {
      // Returning to center after movement stops.
      this._panReturnTimer -= opts.dt;
      const t = Math.max(0, this._panReturnTimer / PAN_RETURN_DURATION);
      this._panYaw *= t;
      if (this._panReturnTimer <= 0) this._panYaw = 0;
    }

    this.syncCamera(cam);
    // Keep the gradient sky centered on the camera (it must never clip).
    updateSkyDome(this.camera.position);

    // The world signature feeds the dirty-flag: terrain/ground/territory/
    // cities/units/labels are rebuilt only when one of these inputs
    // changes. Render options participate too: the gated rebuilds take
    // lod/fog/layer toggles as arguments, so a toggle or zoom-driven LOD
    // change must mark the scene dirty even when world state is stable.
    // Per-frame animTime-driven updates (foam, shoreline, sun arc,
    // shader time) still run on every frame because their input is
    // animTime, not world state.
    const tileSignature =
      computeWorldSignature(state) +
      `@${opts.lod}:${opts.fogEnabled ? 1 : 0}:${opts.showStructure ? 1 : 0}:${opts.showOps ? 1 : 0}:${opts.showLabels ? 1 : 0}` +
      `:atlas${isTerrainAtlasReady() ? 1 : 0}` +
      `:mprops${areMountainPropsReady() ? 1 : 0}` +
      `:fprops${areForestPropsReady() ? 1 : 0}` +
      `:cprops${areCityPropsReady() ? 1 : 0}` +
      `:uprops${unitPropsSignature()}` +
      `:rprops${areResourcePropsReady() ? 1 : 0}` +
      `:sprops${isTerrainScatterReady() ? 1 : 0}` +
      `:wprops${areWonderGlbPropsReady() ? 1 : 0}:${familyBuildingsSignature()}` +
      `:bprops${areRiverBridgesReady() ? 1 : 0}` +
      '';
    const stateDirty = tileSignature !== this.lastTileSignature;
    this.lastTileSignature = tileSignature;

    this._windowFrames++;
    if (stateDirty) this._dirtyFrames++;
    if (this._windowFrames >= 300) {
      this._dirtyRatePct = Math.round((this._dirtyFrames / this._windowFrames) * 1000) / 10;
      this._windowFrames = 0;
      this._dirtyFrames = 0;
    }

    updateHexWorldScene(this.scene, state, opts, this.picker, stateDirty);

    // The shadow pass redraws every city, tree and unit. Idle breathing moves a
    // unit less than one shadow texel, so it does not count; the refresh every 30
    // frames covers any caster that changes without touching the signature.
    const refresh = this._frame++ % SHADOW_REFRESH_FRAMES === 0;
    if (stateDirty || refresh || areUnitsAnimating()) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.postFx) this.postFx.render();
    else this.renderer.render(this.scene, this.camera);
    renderLabels(this.scene, this.camera, this.width, this.height);
  }

  pickAxial(screenX: number, screenY: number): Axial | null {
    const mesh = getTerrainMesh();
    if (!mesh) return null;
    return this.picker.pick(mesh, this.camera, this.width, this.height, screenX, screenY);
  }

  /** Terrain point under the cursor in map space (3D world XZ = map x/y). */
  pickMapPoint(screenX: number, screenY: number): { x: number; y: number } | null {
    const mesh = getTerrainMesh();
    if (!mesh) return null;
    const hit = this.picker.pickPoint(mesh, this.camera, this.width, this.height, screenX, screenY);
    return hit ? { x: hit.x, y: hit.z } : null;
  }

  /** Tile center in map world space (for canvas overlay sync). */
  projectTileCenter(coord: Axial, state: GameState, cam: MapCamera): { x: number; y: number } {
    const tile = state.world.tiles.get(tileKey(coord));
    const elev = tile ? terrainElevation(tile.terrain) : 0;
    const world = axialToWorld3D(coord.q, coord.r, elev);
    world.y += 2;
    return this.screenToMapSpace(world, cam);
  }

  /** Hex corner outline in map world space for canvas overlay. */
  projectHexOutline(
    coord: Axial,
    state: GameState,
    cam: MapCamera,
  ): Array<{ x: number; y: number }> {
    const tile = state.world.tiles.get(tileKey(coord));
    const elev = tile ? terrainElevation(tile.terrain) : 0;
    const center = axialToWorld3D(coord.q, coord.r, elev);
    const corners: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 6; i++) {
      const angle = hexCornerAngle3D(i);
      this.cornerWorld.set(
        center.x + HEX_SIZE * Math.cos(angle),
        center.y + 1.5,
        center.z + HEX_SIZE * Math.sin(angle),
      );
      corners.push(this.screenToMapSpace(this.cornerWorld, cam));
    }
    return corners;
  }

  private screenToMapSpace(world: Vector3, cam: MapCamera): { x: number; y: number } {
    const screen = this.picker.projectToScreen(world, this.camera, this.width, this.height);
    return {
      x: (screen.x - cam.cx) / cam.zoom + cam.x,
      y: (screen.y - cam.cy) / cam.zoom + cam.y,
    };
  }

  getCamera(): ThreeCamera {
    return this.camera;
  }

  /** True once the terrain texture atlas loaded (golden-capture wait). */
  isAtlasReady(): boolean {
    return isTerrainAtlasReady();
  }

  /** % of frames in the last 300-frame window that ran the heavy rebuilds. */
  getDirtyRatePct(): number {
    return this._dirtyRatePct;
  }

  /** Shadow-pipeline introspection for capture scripts and debugging. */
  getShadowDebug(): {
    shadowMapEnabled: boolean;
    sunCastShadow: boolean;
    sunShadowMapAllocated: boolean;
    casters: number;
    receivers: number;
  } {
    let casters = 0;
    let receivers = 0;
    let sunCast = false;
    let sunMap = false;
    this.scene.traverse((o) => {
      const obj = o as unknown as {
        isDirectionalLight?: boolean;
        isMesh?: boolean;
        castShadow?: boolean;
        receiveShadow?: boolean;
        shadow?: { map: unknown };
      };
      if (obj.isDirectionalLight && obj.castShadow) {
        sunCast = true;
        sunMap = Boolean(obj.shadow?.map);
      }
      if (obj.isMesh) {
        if (obj.castShadow) casters++;
        if (obj.receiveShadow) receivers++;
      }
    });
    return {
      shadowMapEnabled: this.renderer.shadowMap.enabled,
      sunCastShadow: sunCast,
      sunShadowMapAllocated: sunMap,
      casters,
      receivers,
    };
  }

  setActive(active: boolean): void {
    this.container.classList.toggle('active', active);
    if (active) this.handleResize();
  }

  resize(): void {
    this.handleResize();
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.postFx?.dispose();
    this.postFx = null;
    disposeLabels(this.container);
    disposeHexWorldScene(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/**
 * Numeric code per terrain for the world-signature hash. Integers instead of
 * strings keep the per-frame signature allocation-free.
 */
const TERRAIN_SIGNATURE_CODES: Record<Terrain, number> = {
  plains: 1,
  forest: 2,
  mountain: 3,
  hills: 4,
  desert: 5,
  ice: 6,
  ocean: 7,
  sacred: 8,
};

/**
 * Hash of the world state inputs that drive the "state-driven" rebuilds
 * in HexWorldScene. Changing any of these forces a rebuild of the
 * terrain mesh, ground plane, territory lines, city clusters, units,
 * and labels. Per-frame animTime-driven updates (foam, shoreline, sun
 * arc, shader time) are NOT gated by this — they run every frame.
 *
 * It must cover every world input the gated rebuilds read, not just
 * entity counts: unit coords/state (units move without changing id),
 * fog/revealed flips (terrain mesh tints by fog), city names and
 * territory growth (labels and territory lines), and the terrain itself
 * (the brush paints a hex in place without touching any count). Misses
 * here freeze the corresponding visual until an unrelated state change —
 * see the Phase-2 audit. It does not include animTime or render options;
 * those are appended at the call site in ThreeMapRenderer.render.
 */
/** Two independent 32-bit lanes (FNV-1a and a murmur-style mix): a change slipping
 *  past both at once is a ~1 in 2^64 event. One shared instance: no garbage per frame. */
class SignatureHash {
  a = 0;
  b = 0;
  reset(): void {
    this.a = 0x811c9dc5;
    this.b = 0x9747b28c;
  }
  num(n: number): void {
    const v = n | 0;
    this.a = Math.imul(this.a ^ v, 0x01000193);
    const k = Math.imul(v, 0x5bd1e995);
    this.b = Math.imul(this.b ^ (k ^ (k >>> 24)), 0x5bd1e995) ^ (this.b >>> 13);
  }
  str(s: string): void {
    for (let i = 0; i < s.length; i++) this.num(s.charCodeAt(i));
    // Terminator: "ab"+"c" and "a"+"bc" must not hash alike.
    this.num(-1);
  }
  digest(): string {
    return `${(this.a >>> 0).toString(36)}.${(this.b >>> 0).toString(36)}`;
  }
}
const sigHash = new SignatureHash();
const SKILL_HEALTH_CODE: Record<string, number> = { ok: 1, stale: 2, broken: 3 };

export function computeWorldSignature(state: GameState): string {
  const tiles = state.world.tiles;
  const cities = state.world.cities;
  const units = state.world.units;
  let revealed = 0;
  let fogged = 0;
  // FNV-1a over (position, terrain): a cheap integer per tile, no strings and
  // no arrays — this runs every frame.
  let terrainHash = 0x811c9dc5;
  for (const t of tiles.values()) {
    if (t.revealed) revealed++;
    if (t.inFog) fogged++;
    const code = TERRAIN_SIGNATURE_CODES[t.terrain] ?? 0;
    terrainHash = Math.imul(
      terrainHash ^ (((t.coord.q * 73856093) ^ (t.coord.r * 19349663) ^ code) | 0),
      0x01000193,
    );
  }
  // Cities and units used to be joined into one long string every frame (a
  // few hundred kB of garbage per second on a big map). The same fields now
  // feed a hash, so the dirty check reacts to exactly the same changes.
  const h = sigHash;
  h.reset();
  for (const c of cities) {
    h.str(c.id);
    h.str(c.name);
    h.num(c.coord.q);
    h.num(c.coord.r);
    h.num(c.territory.length);
    const tile = tiles.get(tileKey(c.coord));
    h.num(tile?.skillHealth ? (SKILL_HEALTH_CODE[tile.skillHealth] ?? 9) : 0);
    // A failed process flips the city's look.
    h.num(c.buildings?.some((b) => b.state === 'failed') ? 1 : 0);
    // Wonder districts: connecting/disconnecting a wonder replaces a territory
    // tile in place (tiles.size unchanged) and must still rebuild its props.
    for (const d of c.districts ?? []) {
      if (d.type === 'wonder') h.str(d.wonderType ?? '');
    }
    h.num(-2);
    // Effective colour (nation colour wins): a flag change rebuilds the
    // territory tint and borders. Same 3-decimal precision as before.
    const color = territoryColorFor(c);
    h.num(Math.round(color[0] * 1000));
    h.num(Math.round(color[1] * 1000));
    h.num(Math.round(color[2] * 1000));
  }
  h.num(-3);
  for (const u of units) {
    h.str(u.id);
    h.str(u.type);
    h.num(u.coord.q);
    h.num(u.coord.r);
    h.str(u.state);
    h.num(u.path.length);
    h.num(u.pathIndex ?? 0);
  }
  h.str(state.selectedUnit?.id ?? '');
  return `${tiles.size}#${revealed}#${fogged}#${terrainHash}#${cities.length}#${units.length}#${h.digest()}`;
}

export type { HexSceneRenderOptions };
