// ─── RepoCiv — Terrain inference from file extensions + terrain colors ───────

import type { Terrain } from '../types.ts';

// ─── Terrain inference ──────────────────────────────────────────────────────
const EXTENSION_WEIGHT: Record<string, Terrain> = {
  // Web / frontend
  ts: 'plains',
  tsx: 'plains',
  js: 'plains',
  jsx: 'plains',
  vue: 'plains',
  svelte: 'plains',
  mjs: 'plains',
  cjs: 'plains',
  // ML / data
  py: 'forest',
  ipynb: 'forest',
  r: 'forest',
  jl: 'forest',
  // Systems / low-level
  rs: 'mountain',
  go: 'mountain',
  cpp: 'mountain',
  c: 'mountain',
  h: 'mountain',
  hpp: 'mountain',
  java: 'mountain',
  kt: 'mountain',
  // Binary / heavy
  pt: 'mountain',
  onnx: 'mountain',
  h5: 'mountain',
  pkl: 'mountain',
  db: 'mountain',
  // Docs / config
  md: 'desert',
  txt: 'desert',
  json: 'desert',
  yaml: 'desert',
  yml: 'desert',
  toml: 'desert',
  xml: 'desert',
  html: 'desert',
  css: 'desert',
  scss: 'desert',
  sh: 'desert',
  bash: 'desert',
};

const TERRAIN_WEIGHTS: Record<Terrain, number> = {
  plains: 1,
  forest: 2,
  mountain: 3,
  desert: 1,
  ocean: 1,
  ice: 1,
  hills: 1,
  sacred: 1,
};

export function inferTerrain(extensions: Record<string, number>): Terrain {
  let best: Terrain = 'plains';
  let bestScore = 0;
  let totalCounted = 0;
  for (const [ext, count] of Object.entries(extensions)) {
    const t = EXTENSION_WEIGHT[ext];
    if (!t) continue;
    totalCounted += count;
    const score = count * TERRAIN_WEIGHTS[t];
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  if (totalCounted === 0) return 'desert';
  return best;
}

// Actividad modula el bioma del lenguaje: ≤30 días vivo = bioma base,
// 31–180 = un paso más frío, >180 = helado. -1 (sin git) no modula.
const COLDER_STEP: Record<Terrain, Terrain> = {
  forest: 'plains',
  plains: 'hills',
  mountain: 'hills',
  hills: 'ice',
  desert: 'ice',
  ocean: 'ocean',
  ice: 'ice',
  sacred: 'sacred',
};

export function terrainWithActivity(base: Terrain, lastCommitDays: number): Terrain {
  if (lastCommitDays > 180) return 'ice';
  if (lastCommitDays > 30) return COLDER_STEP[base];
  return base;
}

// ─── Terrain colors (Canvas fill + iso side faces) ───────────────────────────
export const TERRAIN_COLOR: Record<
  Terrain,
  { fill: string; stroke: string; side: string; gradient?: [string, string] }
> = {
  plains: {
    fill: '#7ba05b',
    stroke: '#5a7a3a',
    side: '#688f4a',
    gradient: ['#8db870', '#6a8f4a'],
  },
  forest: {
    fill: '#2d5a27',
    stroke: '#1e3d18',
    side: '#264a22',
    gradient: ['#3a7032', '#234a1f'],
  },
  mountain: {
    fill: '#6b6b6b',
    stroke: '#4a4a4a',
    side: '#5a5a5a',
    gradient: ['#7d7d7d', '#5a5a5a'],
  },
  desert: {
    fill: '#d4a574',
    stroke: '#b07a4a',
    side: '#b89062',
    gradient: ['#dfb285', '#c49564'],
  },
  ocean: {
    fill: '#2b6da5',
    stroke: '#1b5585',
    side: '#245a88',
    gradient: ['#3a8bc8', '#225590'],
  },
  ice: {
    fill: '#c8d8e0',
    stroke: '#a0b0c0',
    side: '#aab8be',
    gradient: ['#ddeaf0', '#b0c0d0'],
  },
  hills: {
    fill: '#8da86b',
    stroke: '#6a8a4b',
    side: '#78925b',
    gradient: ['#9db87b', '#7a9a5b'],
  },
  sacred: {
    fill: '#1e1530',
    stroke: '#c8a84b',
    side: '#181028',
    gradient: ['#2a1d40', '#140e22'],
  },
};
