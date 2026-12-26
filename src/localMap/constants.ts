// ─── RepoCiv — Local map: file tree shape and grid / power / climate constants ─

// ─── File tree node (mirrors bridge API shape) ────────────────────────────────
export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: FileNode[];
}

// ─── Grid constants ────────────────────────────────────────────────────────────
export const WALL_THICKNESS = 1;
export const MIN_ROOM_SIZE = 4;
export const MAX_DEPTH = 3;
export const MIN_GRID = 60;

// Power constants
export const CONDUIT_SPACING = 4; // tiles between conduit lines
export const GENERATOR_WATTS = 2000;
export const BATTERY_STORED = 5000;
export const SOLAR_WATTS = 800;

// Temperature constants
export const HEATER_WATTS = 500;
export const COOLER_WATTS = 500;
export const DEFAULT_TARGET_TEMP = 21; // Celsius
