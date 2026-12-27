// ─── RepoCiv — Local Map Generator ───────────────────────────────────────────
// Converts a repo file tree into a RimWorld-style 2D grid of rooms + workbenches.
// BFS traversal assigns each folder a rectangular "room" proportional to its file count.
// Files become "workbench" tiles inside their room.

import type { LocalWorld, LocalRoom, Workbench } from './types.ts';
import { WALL_THICKNESS, MIN_ROOM_SIZE, MAX_DEPTH, MIN_GRID } from './localMap/constants.ts';
import type { FileNode } from './localMap/constants.ts';
import {
  collectFolders,
  countFiles,
  collectFiles,
  computeRoomSize,
  placeRoom,
  expandGrid,
  makeRoom,
  makeWorkbench,
  buildGrid,
  layoutOfficeRooms,
  addCorridors,
} from './localMap/layout.ts';
import { furnishRooms, decorateCorridors } from './localMap/furnishing.ts';
import { placePowerSystem, placeRestAreas, placeTemperatureSystem } from './localMap/systems.ts';
export { BATTERY_STORED } from './localMap/constants.ts';

// ─── Entry point (browser-safe: accepts FileNode tree) ───────────────────────
function buildLocalWorld(repoId: string, root: FileNode): LocalWorld {
  const folders = collectFolders(root, MAX_DEPTH);
  folders.unshift({ path: root.path, name: root.name, node: root, depth: 0 });
  folders.sort((a, b) => b.depth - a.depth);

  let gridWidth = Math.max(MIN_ROOM_SIZE * 2 + WALL_THICKNESS * 2, MIN_GRID);
  let gridHeight = Math.max(MIN_ROOM_SIZE * 2 + WALL_THICKNESS * 2, MIN_GRID);

  const rooms: LocalRoom[] = [];
  const workbenches: Workbench[] = [];

  // ─── Reception / Spawn Hall (lobby before any departmental rooms) ──────────
  const totalFiles = countFiles(root, MAX_DEPTH);
  const lobbyW = Math.max(8, Math.min(14, Math.ceil(Math.sqrt(totalFiles * 0.6))));
  const lobbyH = Math.max(6, Math.min(10, Math.ceil((totalFiles / lobbyW) * 0.4)));
  const lobbyPlaced = placeRoom(gridWidth, gridHeight, rooms, lobbyW, lobbyH, WALL_THICKNESS);
  if (!lobbyPlaced.fits) {
    const newSize = expandGrid(gridWidth, gridHeight, lobbyW, lobbyH, 'vertical_overflow');
    gridWidth = newSize.w;
    gridHeight = newSize.h;
  }
  // Force placement at top-left if shelf algorithm didn't find space
  const lobbyX = lobbyPlaced.x ?? WALL_THICKNESS;
  const lobbyY = lobbyPlaced.y ?? WALL_THICKNESS;
  const lobbyRoom: LocalRoom = {
    id: '__lobby__',
    label: 'Reception',
    w: lobbyW,
    h: lobbyH,
    folderPath: root.path,
    folderName: root.name,
    x: lobbyX,
    y: lobbyY,
    width: lobbyW,
    height: lobbyH,
    workbenches: [],
    zoneType: 'reception',
    zoneLabel: 'Reception',
  };
  rooms.push(lobbyRoom);

  for (const folder of folders) {
    const fileCount = countFiles(folder.node, MAX_DEPTH - folder.depth);
    if (fileCount === 0) continue;

    const { width, height } = computeRoomSize(fileCount);
    const placed = placeRoom(gridWidth, gridHeight, rooms, width, height, WALL_THICKNESS);

    if (!placed.fits) {
      const newSize = expandGrid(
        gridWidth,
        gridHeight,
        width,
        height,
        placed.reason ?? 'vertical_overflow',
      );
      gridWidth = newSize.w;
      gridHeight = newSize.h;
      const retry = placeRoom(gridWidth, gridHeight, rooms, width, height, WALL_THICKNESS);
      if (!retry.fits) continue;
      rooms.push(makeRoom(folder, retry.x!, retry.y!, width, height));
    } else {
      rooms.push(makeRoom(folder, placed.x!, placed.y!, width, height));
    }

    const room = rooms[rooms.length - 1]!;
    const files = collectFiles(folder.node, MAX_DEPTH - folder.depth);
    for (const file of files) {
      if (room.workbenches.length >= (width - WALL_THICKNESS * 2) * (height - WALL_THICKNESS * 2))
        break;
      const wb = makeWorkbench(file, repoId);
      room.workbenches.push(wb);
      workbenches.push(wb);
    }
  }

  const npcs: import('./types.ts').LocalNpc[] = [];

  const grid = buildGrid(gridWidth, gridHeight, rooms, WALL_THICKNESS);
  layoutOfficeRooms(grid, rooms, gridWidth, gridHeight, WALL_THICKNESS);
  furnishRooms(grid, rooms, gridWidth, gridHeight, WALL_THICKNESS, npcs);
  addCorridors(grid, rooms, gridWidth, gridHeight);
  decorateCorridors(grid, gridWidth, gridHeight);

  // Colocar un kiosko en una coordenada central de la primera sala para CDaily
  if (repoId.toLowerCase() === 'cdaily' && rooms.length > 0 && rooms[0]) {
    const room = rooms[0];
    const kx = room.x + Math.floor(room.width / 2);
    const ky = room.y + Math.floor(room.height / 2);
    if (grid[ky] && grid[ky][kx]) {
      grid[ky][kx].type = 'kiosk';
    }
  }

  // ─── Power System: place conduits + generators/batteries/solar ──────────────
  const { powerGrid, powerSources, powerConsumers } = placePowerSystem(
    grid,
    rooms,
    gridWidth,
    gridHeight,
  );

  // ─── Rest Areas: place beds in bedroom/barracks rooms ───────────────────────
  const restAreas = placeRestAreas(grid, rooms, gridWidth, gridHeight);

  // ─── Temperature System: place heaters/coolers/vents ─────────────────────────
  const roomClimates = placeTemperatureSystem(grid, rooms, gridWidth, gridHeight);

  return {
    repoId,
    grid,
    rooms,
    width: gridWidth,
    height: gridHeight,
    workbenches,
    powerGrid,
    powerSources,
    powerConsumers,
    restAreas,
    roomClimates,
    npcs,
    deskAssignments: new Map(),
  };
}

// ─── Browser API entry point: convert flat path list → FileNode tree ──────────
export function buildLocalWorldFromPaths(repoId: string, filePaths: string[]): LocalWorld {
  const root: FileNode = { name: repoId, path: repoId, type: 'dir', children: [] };

  for (const fp of filePaths) {
    const parts = fp.split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const isFile = i === parts.length - 1;
      let child = node.children!.find((c) => c.name === part);
      if (!child) {
        child = {
          name: part,
          path: parts.slice(0, i + 1).join('/'),
          type: isFile ? 'file' : 'dir',
          children: isFile ? undefined : [],
        };
        node.children!.push(child);
      }
      if (!isFile) node = child;
    }
  }

  return buildLocalWorld(repoId, root);
}

// ─── Async: fetch file list from bridge API, build world ─────────────────────
export async function generateLocalWorldFromApi(repoId: string): Promise<LocalWorld> {
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(repoId)}`);
    if (res.ok) {
      const data = (await res.json()) as { files?: string[]; tree?: FileNode };
      if (data.tree) return buildLocalWorld(repoId, data.tree);
      if (data.files) return buildLocalWorldFromPaths(repoId, data.files);
    }
  } catch {
    // fall through to mock
  }
  return buildMockLocalWorld(repoId);
}

// ─── Mock builder (for tests and fallback) ────────────────────────────────────
export function buildMockLocalWorld(repoId = 'repociv'): LocalWorld {
  const root: FileNode = {
    name: repoId,
    path: `/repos/${repoId}`,
    type: 'dir',
    children: [
      {
        name: 'src',
        path: `/repos/${repoId}/src`,
        type: 'dir',
        children: [
          { name: 'main.ts', path: `/repos/${repoId}/src/main.ts`, type: 'file' },
          { name: 'game.ts', path: `/repos/${repoId}/src/game.ts`, type: 'file' },
          { name: 'renderer.ts', path: `/repos/${repoId}/src/renderer.ts`, type: 'file' },
          { name: 'hex.ts', path: `/repos/${repoId}/src/hex.ts`, type: 'file' },
          { name: 'pathfinding.ts', path: `/repos/${repoId}/src/pathfinding.ts`, type: 'file' },
          { name: 'localMap.ts', path: `/repos/${repoId}/src/localMap.ts`, type: 'file' },
          {
            name: 'ui',
            path: `/repos/${repoId}/src/ui`,
            type: 'dir',
            children: [
              { name: 'hud.ts', path: `/repos/${repoId}/src/ui/hud.ts`, type: 'file' },
              { name: 'chat.ts', path: `/repos/${repoId}/src/ui/chat.ts`, type: 'file' },
            ],
          },
        ],
      },
      {
        name: 'docs',
        path: `/repos/${repoId}/docs`,
        type: 'dir',
        children: [{ name: 'ROADMAP.md', path: `/repos/${repoId}/docs/ROADMAP.md`, type: 'file' }],
      },
      { name: 'package.json', path: `/repos/${repoId}/package.json`, type: 'file' },
    ],
  };
  return buildLocalWorld(repoId, root);
}
