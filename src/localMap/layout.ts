// ─── RepoCiv — Local map layout: folders → rooms, packing, grid and corridors ─

import type { LocalRoom, LocalTile, LocalTileType, Workbench, OfficeZoneType } from '../types.ts';
import { applyOfficeLayout, teamClusterCapacity, MAX_DESKS_PER_ROOM } from '../officeLayout.ts';
import { WALL_THICKNESS, MIN_ROOM_SIZE } from './constants.ts';
import type { FileNode } from './constants.ts';

let _workbenchIdCounter = 0;

// ─── Folder collector (BFS) ───────────────────────────────────────────────────
interface FolderEntry {
  path: string;
  name: string;
  node: FileNode;
  depth: number;
}

export function collectFolders(node: FileNode, maxDepth: number): FolderEntry[] {
  const result: FolderEntry[] = [];
  const queue: Array<{ node: FileNode; depth: number }> = [];

  for (const child of node.children ?? []) {
    if (child.type === 'dir') queue.push({ node: child, depth: 1 });
  }

  while (queue.length > 0) {
    const entry = queue.shift()!;
    const { node: dir, depth } = entry;
    if (!dir || depth > maxDepth) continue;
    result.push({ path: dir.path, name: dir.name, node: dir, depth });
    for (const child of dir.children ?? []) {
      if (child.type === 'dir') queue.push({ node: child, depth: depth + 1 });
    }
  }

  return result;
}

export function countFiles(node: FileNode | undefined, remainingDepth: number): number {
  if (!node || remainingDepth <= 0) return 0;
  let count = 0;
  for (const child of node.children ?? []) {
    if (child.type === 'file') count++;
    else if (child.type === 'dir') count += countFiles(child, remainingDepth - 1);
  }
  return count;
}

export function collectFiles(node: FileNode | undefined, remainingDepth: number): FileNode[] {
  if (!node || remainingDepth <= 0) return [];
  const files: FileNode[] = [];
  for (const child of node.children ?? []) {
    if (child.type === 'file') files.push(child);
    else if (child.type === 'dir') files.push(...collectFiles(child, remainingDepth - 1));
  }
  return files;
}

// ─── Office Zone Classification (Phase 2) ────────────────────────────────────
function classifyFolderZone(
  folderName: string,
  folderPath: string,
  depth: number,
): { zoneType: OfficeZoneType; zoneLabel: string } {
  const name = folderName.toLowerCase();
  const path = folderPath.toLowerCase();

  // Root repo room: the dedicated __lobby__ already provides the reception;
  // this room holds the repo's root-level files, so it needs desks. As a
  // 'reception' zone it got NO desk layout and rendered as a giant empty
  // hall whenever the repo keeps many files at the root.
  if (depth === 0) return { zoneType: 'team_cluster', zoneLabel: 'Open Space' };

  // Team clusters: core code directories
  if (
    name === 'src' ||
    name === 'lib' ||
    name === 'app' ||
    name === 'core' ||
    name === 'api' ||
    name === 'services' ||
    name === 'components' ||
    name === 'modules' ||
    name === 'ui' ||
    name === 'frontend' ||
    name === 'backend' ||
    name === 'client' ||
    name === 'server'
  ) {
    return { zoneType: 'team_cluster', zoneLabel: 'Engineering' };
  }

  // Meeting / knowledge sharing
  if (
    name === 'docs' ||
    name === 'doc' ||
    name === 'wiki' ||
    name === 'guides' ||
    name === 'tutorials' ||
    name === 'handbook' ||
    name === 'knowledge'
  ) {
    return { zoneType: 'meeting', zoneLabel: 'Knowledge' };
  }

  // Focus / quiet verification
  if (
    name === 'tests' ||
    name === 'test' ||
    name === 'spec' ||
    name === 'e2e' ||
    name === 'integration' ||
    name === 'unit' ||
    name === 'qa' ||
    name === 'coverage'
  ) {
    return { zoneType: 'focus', zoneLabel: 'Focus' };
  }

  // Infra / server room
  if (
    name === 'config' ||
    name === 'ci' ||
    name === 'deploy' ||
    name === 'infra' ||
    name === 'infrastructure' ||
    name === 'terraform' ||
    name === 'docker' ||
    name === 'kubernetes' ||
    name === 'k8s' ||
    name === 'helm' ||
    name === 'ansible' ||
    name === '.github' ||
    name === 'scripts' ||
    name === 'build' ||
    name === 'dist' ||
    name === 'out'
  ) {
    return { zoneType: 'infra', zoneLabel: 'Infrastructure' };
  }

  // Break / exploration
  if (
    name === 'examples' ||
    name === 'demo' ||
    name === 'playground' ||
    name === 'samples' ||
    name === 'storybook' ||
    name === 'showcase' ||
    name === 'experiments'
  ) {
    return { zoneType: 'break', zoneLabel: 'Innovation' };
  }

  // Biophilic / assets
  if (
    name === 'public' ||
    name === 'assets' ||
    name === 'static' ||
    name === 'images' ||
    name === 'fonts' ||
    name === 'media' ||
    name === 'resources' ||
    name === 'styles' ||
    name === 'css'
  ) {
    return { zoneType: 'biophilic', zoneLabel: 'Design' };
  }

  // Heuristic: if path contains src/ but isn't src itself → team cluster
  if (path.includes('/src/') || path.includes('\\src\\')) {
    return { zoneType: 'team_cluster', zoneLabel: 'Engineering' };
  }

  // Default fallback
  return { zoneType: 'team_cluster', zoneLabel: 'Team' };
}

// ─── Room sizing ───────────────────────────────────────────────────────────────
/** Size a room for its desk count using the SAME geometry the layout uses
 *  (teamClusterCapacity), so capacity and placement can't drift apart.
 *  Desk count is capped at MAX_DESKS_PER_ROOM — beyond that, rooms stop
 *  growing and the renderer's cluster pill summarizes the overflow. This is
 *  what keeps every room compact enough to read as a room (walls visible in
 *  frame) instead of a screen-filling desk carpet. */
export function computeRoomSize(fileCount: number): { width: number; height: number } {
  const deskTarget = Math.max(1, Math.min(fileCount, MAX_DESKS_PER_ROOM));
  let width = MIN_ROOM_SIZE;
  let height = MIN_ROOM_SIZE;
  while (
    teamClusterCapacity(width - WALL_THICKNESS * 2, height - WALL_THICKNESS * 2) < deskTarget
  ) {
    if (width <= height) width++;
    else height++;
  }
  return { width, height };
}

// ─── Rect packing (shelf algorithm) ───────────────────────────────────────────
interface PlaceResult {
  fits: boolean;
  x?: number;
  y?: number;
  reason?: string;
}

export function placeRoom(
  gridW: number,
  gridH: number,
  existingRooms: LocalRoom[],
  width: number,
  height: number,
  wallThick: number,
): PlaceResult {
  const SHELF_SPACE = 3;
  const shelves: Array<{ y: number; rooms: LocalRoom[] }> = [];

  for (const room of existingRooms) {
    let added = false;
    for (const shelf of shelves) {
      if (Math.abs(shelf.y - room.y) < SHELF_SPACE) {
        shelf.rooms.push(room);
        added = true;
        break;
      }
    }
    if (!added) shelves.push({ y: room.y, rooms: [room] });
  }
  shelves.sort((a, b) => a.y - b.y);

  let cursorY = wallThick;
  for (const shelf of shelves) {
    let cursorX = wallThick;
    for (const r of shelf.rooms) cursorX = Math.max(cursorX, r.x + r.width + SHELF_SPACE);
    if (cursorX + width <= gridW - wallThick) return { fits: true, x: cursorX, y: shelf.y };
    const shelfBottom = Math.max(...shelf.rooms.map((r) => r.y + r.height));
    cursorY = Math.max(cursorY, shelfBottom + SHELF_SPACE);
  }

  if (cursorY + height <= gridH - wallThick) return { fits: true, x: wallThick, y: cursorY };
  return { fits: false, reason: 'vertical_overflow' };
}

export function expandGrid(
  currentW: number,
  currentH: number,
  roomW: number,
  roomH: number,
  reason: string,
): { w: number; h: number } {
  if (reason === 'vertical_overflow') {
    return { w: currentW, h: Math.max(currentH * 2, currentH + roomH + 10) };
  }
  return { w: Math.max(currentW * 2, currentW + roomW + 10), h: currentH };
}

// ─── Room factory ──────────────────────────────────────────────────────────────
export function makeRoom(
  folder: FolderEntry,
  x: number,
  y: number,
  width: number,
  height: number,
): LocalRoom {
  const { zoneType, zoneLabel } = classifyFolderZone(folder.name, folder.path, folder.depth);
  const subFolderNames =
    folder.node.children?.filter((c) => c.type === 'dir').map((c) => c.name) ?? [];
  return {
    id: folder.path,
    label: folder.name,
    w: width,
    h: height,
    folderPath: folder.path,
    folderName: folder.name,
    x,
    y,
    width,
    height,
    workbenches: [],
    zoneType,
    zoneLabel,
    subFolderNames,
  };
}

// ─── Workbench factory ─────────────────────────────────────────────────────────
export function makeWorkbench(file: FileNode, repoId: string): Workbench {
  const ext = file.name.includes('.') ? file.name.split('.').pop()! : '';
  return {
    id: String(++_workbenchIdCounter),
    filePath: file.path,
    fileName: file.name,
    extension: ext,
    isTest: /\.(test|spec)\.[^.]+$/.test(file.name),
    repoPath: repoId,
  };
}

// ─── Grid builder ──────────────────────────────────────────────────────────────
export function buildGrid(
  width: number,
  height: number,
  rooms: LocalRoom[],
  _wallThick: number,
): LocalTile[][] {
  const grid: LocalTile[][] = Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) => ({
      x,
      y,
      type: 'floor' as LocalTileType,
      roomId: null,
      workbench: null,
    })),
  );

  for (const room of rooms) {
    const { x, y, width: w, height: h } = room;

    for (let ry = y; ry < y + h; ry++) {
      for (let rx = x; rx < x + w; rx++) {
        if (!inBounds(rx, ry, width, height)) continue;
        const isWall = ry === y || ry === y + h - 1 || rx === x || rx === x + w - 1;
        grid[ry]![rx]!.type = isWall ? 'wall' : 'floor';
        grid[ry]![rx]!.roomId = room.id;
      }
    }

    // Workbenches are placed on desk cells by layoutOfficeRooms()
  }

  return grid;
}

// ─── Cubicle layout pass (desk-aligned workbenches) ───────────────────────────
export function layoutOfficeRooms(
  grid: LocalTile[][],
  rooms: LocalRoom[],
  gridW: number,
  gridH: number,
  wallThick: number,
): void {
  for (const room of rooms) {
    if (room.workbenches.length === 0 && room.zoneType !== 'reception') continue;
    applyOfficeLayout(room, grid, gridW, gridH, wallThick);
  }
}

// ─── Corridors: connect adjacent rooms ─────────────────────────────────────────
export function addCorridors(
  grid: LocalTile[][],
  rooms: LocalRoom[],
  gridW: number,
  gridH: number,
): void {
  if (rooms.length < 2) return;

  const sorted = [...rooms].sort((a, b) => (Math.abs(a.y - b.y) < 5 ? a.x - b.x : a.y - b.y));

  for (let i = 0; i < sorted.length - 1; i++) {
    const roomA = sorted[i]!;
    const roomB = sorted[i + 1]!;
    const y = Math.round((roomA.y + roomA.height / 2 + roomB.y + roomB.height / 2) / 2);
    const xStart = roomA.x + roomA.width - 1;
    const xEnd = roomB.x;
    for (let x = xStart; x <= xEnd; x++) {
      if (inBounds(x, y, gridW, gridH)) {
        const tile = grid[y]![x]!;
        if (tile.type === 'wall') tile.type = 'door';
        else if (tile.type === 'floor') tile.type = 'path';
      }
      // Widen corridor visually: paint adjacent floor tiles as path
      for (const dy of [-1, 1]) {
        const ny = y + dy;
        if (inBounds(x, ny, gridW, gridH)) {
          const neighbor = grid[ny]![x]!;
          if (neighbor.type === 'floor') neighbor.type = 'path';
        }
      }
    }
  }
}

export function inBounds(x: number, y: number, w: number, h: number): boolean {
  return x >= 0 && y >= 0 && x < w && y < h;
}
