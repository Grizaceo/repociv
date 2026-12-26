// ─── RepoCiv — Iso local: projection, palette and render state shared by the draw modules ─

import type { LocalUnit, LocalWorld, ZoneType } from '../types.ts';
import { isoProject as officeIsoProject } from '../isoOfficeSprites.ts';

export const isoProject = officeIsoProject;

export const ISO_FLOOR: Record<string, string> = {
  team_cluster: '#6B8FB5',
  meeting: '#D49B3A',
  focus: '#4A8F4A',
  break: '#C47A4A',
  infra: '#7A8B9E',
  reception: '#C4B8A0',
  biophilic: '#4A9E8E',
  path: '#B8B8B8',
  // Ground with no room on it. At #A8A8A8 it painted a light-grey slab over
  // every part of the grid the office does not use, which on the dark sector
  // ground reads as a hole in the floor rather than as unbuilt space. Keep it
  // just above the backdrop so the tile grid still reads, and no brighter.
  outside: '#232830',
};
export const ISO_WALL_FACE = '#C8C8C8';
export const ISO_WALL_SIDE = '#B0B0B0';
export const ISO_WALL_TOP = '#D8D8D8';
export const ISO_DOOR_WOOD = '#B89860';
export const ISO_DOOR_GLASS = 'rgba(180, 210, 230, 0.4)';
export const ISO_WINDOW_SKY: [string, string] = [
  'rgba(140, 190, 220, 0.5)',
  'rgba(180, 210, 230, 0.3)',
];
export const ISO_HELMET = '#E8B830';
export const ISO_SHADOW = 'rgba(80, 80, 80, 0.18)';
export const ISO_SELECTION = '#B08040';

export interface IsoRenderState {
  ctx: CanvasRenderingContext2D;
  cam: { x: number; y: number; zoom: number; cx: number; cy: number };
  world: LocalWorld;
  localUnits: LocalUnit[];
  dt: number;
  lodLow: boolean;
  view: { x0: number; y0: number; x1: number; y1: number };
  tokens: Record<string, string>;
  extColor: Record<string, string>;
  isoStaticLayer: HTMLCanvasElement | null;
  isoStaticOffsetX: number;
  isoStaticOffsetY: number;
  powerOverlay: boolean;
  temperatureOverlay: boolean;
  workbenchLabelOverlay: boolean;
  debugOverlay: boolean;
  zonePaintMode: ZoneType | null;
  zonePaintStart: { x: number; y: number } | null;
  zonePaintCurrent: { x: number; y: number } | null;
  hoveredTile: { x: number; y: number } | null;
  hoveredUnit: LocalUnit | null;
  doorOpenStates: Map<string, number>;
  fpsValue: number;
  onUnitRendered: ((unit: LocalUnit, screenX: number, screenY: number) => void) | null;
  spawnZzz: (x: number, y: number) => void;
  spawnBreath: (x: number, y: number) => void;
  darkenHex: (hex: string, pct: number) => string;
}

export interface IsoTileRenderState {
  ctx: CanvasRenderingContext2D;
  world: LocalWorld;
  tokens: Record<string, string>;
  extColor: Record<string, string>;
  doorOpenStates: Map<string, number>;
  spawnZzz: (x: number, y: number) => void;
  spawnBreath: (x: number, y: number) => void;
  darkenHex: (hex: string, pct: number) => string;
  cam?: { x: number; y: number; zoom: number; cx: number; cy: number };
  hoveredUnit?: LocalUnit | null;
  onUnitRendered?: ((unit: LocalUnit, screenX: number, screenY: number) => void) | null;
  fpsValue?: number;
}
