// ─── RepoCiv — Local map furnishing: desks, windows, corridor decoration ─────

import type { LocalRoom, LocalTile, LocalTileType } from '../types.ts';
import { isLayoutReservedTile } from '../officeLayout.ts';
import { inBounds } from './layout.ts';

// ─── Office Furnishing Pass (Phase 3) ──────────────────────────────────────────
export function furnishRooms(
  grid: LocalTile[][],
  rooms: LocalRoom[],
  gridW: number,
  gridH: number,
  wallThick: number,
  npcs?: import('../types.ts').LocalNpc[],
): void {
  for (const room of rooms) {
    const zone = room.zoneType ?? 'team_cluster';
    const innerX0 = room.x + wallThick;
    const innerY0 = room.y + wallThick;
    const innerX1 = room.x + room.width - wallThick - 1;
    const innerY1 = room.y + room.height - wallThick - 1;

    // Collect interior floor tiles (exclude layout-reserved cubicle tiles)
    const floors: Array<{ x: number; y: number }> = [];
    for (let ry = innerY0; ry <= innerY1; ry++) {
      for (let rx = innerX0; rx <= innerX1; rx++) {
        if (!inBounds(rx, ry, gridW, gridH)) continue;
        const tile = grid[ry]![rx]!;
        if (tile.type === 'floor' && !isLayoutReservedTile(tile)) floors.push({ x: rx, y: ry });
      }
    }
    if (floors.length === 0) continue;

    // Helper to place a single-tile furnishing
    const place = (x: number, y: number, type: LocalTileType) => {
      if (!inBounds(x, y, gridW, gridH)) return;
      const tile = grid[y]![x]!;
      if (tile.type === 'floor') tile.type = type;
    };

    // Helper: find floor tiles adjacent to a specific wall direction
    const wallAdjacentFloors = (dx: number, dy: number) =>
      floors.filter((f) => {
        const wx = f.x + dx;
        const wy = f.y + dy;
        return inBounds(wx, wy, gridW, gridH) && grid[wy]![wx]!.type === 'wall';
      });

    switch (zone) {
      case 'team_cluster': {
        // Whiteboards on north or south wall (place before desks so they don't get blocked)
        const northWall = wallAdjacentFloors(0, -1);
        const southWall = wallAdjacentFloors(0, 1);
        const wbCandidates = northWall.length > 0 ? northWall : southWall;
        // Reserves the manager NPC's tile so later furniture passes don't draw on top of it.
        let npcTile: { x: number; y: number } | null = null;
        if (wbCandidates.length > 0) {
          const mid = Math.floor(wbCandidates.length / 2);
          const wbX = wbCandidates[mid]!.x;
          const wbY = wbCandidates[mid]!.y;
          place(wbX, wbY, 'whiteboard');
          // Spawn manager NPC one tile toward the room interior from the whiteboard.
          // wbCandidates is always drawn from northWall/southWall, so wbY is always
          // innerY0 (north wall) or innerY1 (south wall) — interior is south/north respectively.
          if (npcs) {
            const ny = wbY === innerY0 ? wbY + 1 : wbY - 1;
            if (inBounds(wbX, ny, gridW, gridH) && grid[ny]![wbX]!.type === 'floor') {
              npcTile = { x: wbX, y: ny };
              npcs.push({
                id: `npc-${room.id}`,
                name: room.zoneLabel ?? room.folderName,
                color: '#A0A0B0',
                gridX: wbX,
                gridY: ny,
                roomId: room.id,
                type: 'manager',
              });
            }
          }
        }
        const isFreeFloor = (x: number, y: number) => {
          const t = grid[y]![x]!;
          return (
            t.type === 'floor' &&
            !isLayoutReservedTile(t) &&
            !(npcTile && npcTile.x === x && npcTile.y === y)
          );
        };
        // Anchor furniture lives on the walkway ring, like the reference
        // office: a watercooler against the north wall near the NE corner
        // and a planter in each free inner corner. Nothing is scattered
        // between desks — the open floor is what keeps the grid readable.
        if (northWall.length > 1) {
          const wc = northWall[northWall.length - 2]!;
          if (isFreeFloor(wc.x, wc.y)) place(wc.x, wc.y, 'watercooler');
        }
        const cornerTiles = [
          { x: innerX0, y: innerY0 },
          { x: innerX1, y: innerY0 },
          { x: innerX0, y: innerY1 },
          { x: innerX1, y: innerY1 },
        ];
        for (const c of cornerTiles) {
          if (inBounds(c.x, c.y, gridW, gridH) && isFreeFloor(c.x, c.y)) {
            place(c.x, c.y, 'planter');
          }
        }
        break;
      }
      case 'meeting': {
        // Central meeting table (1 tile, or 2x1 if room is wide enough)
        const centerIdx = Math.floor(floors.length / 2);
        const center = floors[centerIdx]!;
        place(center.x, center.y, 'meeting_room');
        if (floors.length > 6) {
          // Try to place a 2nd table tile to the right
          place(center.x + 1, center.y, 'meeting_room');
        }
        // Whiteboard on one wall
        const wbCandidates =
          wallAdjacentFloors(0, -1).length > 0
            ? wallAdjacentFloors(0, -1)
            : wallAdjacentFloors(0, 1);
        if (wbCandidates.length > 0) {
          const mid = Math.floor(wbCandidates.length / 2);
          place(wbCandidates[mid]!.x, wbCandidates[mid]!.y, 'whiteboard');
        }
        // Windows on actual wall tiles (see reception note)
        placeWallWindows(grid, room, gridW, gridH);
        break;
      }
      case 'focus': {
        // Phone booths in corners
        const corners = [
          { x: innerX0, y: innerY0 },
          { x: innerX1, y: innerY0 },
          { x: innerX0, y: innerY1 },
          { x: innerX1, y: innerY1 },
        ];
        let booths = 0;
        for (const c of corners) {
          if (grid[c.y]![c.x]!.type === 'floor' && booths < 2) {
            place(c.x, c.y, 'phone_booth');
            booths++;
          }
        }
        // Whiteboard for quiet notes
        const wbCandidates =
          wallAdjacentFloors(0, -1).length > 0
            ? wallAdjacentFloors(0, -1)
            : wallAdjacentFloors(0, 1);
        if (wbCandidates.length > 0) {
          place(wbCandidates[0]!.x, wbCandidates[0]!.y, 'whiteboard');
        }
        // Floor lamp at NW interior corner (if still a floor tile)
        if (inBounds(innerX0, innerY0, gridW, gridH) && grid[innerY0]![innerX0]!.type === 'floor') {
          grid[innerY0]![innerX0]!.decor = 'focus_lamp';
        }
        break;
      }
      case 'break': {
        // Watercooler near center or first available (place before sofa)
        if (floors.length > 0) {
          const centerIdx = Math.floor(floors.length / 2);
          place(floors[centerIdx]!.x, floors[centerIdx]!.y, 'watercooler');
        }
        // Break area counter near north wall or first available
        const northWall = wallAdjacentFloors(0, -1);
        if (northWall.length > 0) {
          const mid = Math.floor(northWall.length / 2);
          place(northWall[mid]!.x, northWall[mid]!.y, 'break_area');
        } else if (floors.length > 0) {
          place(floors[0]!.x, floors[0]!.y, 'break_area');
        }
        // Planter for atmosphere
        if (floors.length > 1) {
          place(floors[1]!.x, floors[1]!.y, 'planter');
        }
        // Coffee machine at NE interior corner (if still a floor tile)
        if (inBounds(innerX1, innerY0, gridW, gridH) && grid[innerY0]![innerX1]!.type === 'floor') {
          grid[innerY0]![innerX1]!.decor = 'coffee_machine';
        }
        // Sofa: try 2x1 against south wall, or single sofa if room is small
        const southWall = wallAdjacentFloors(0, 1);
        if (southWall.length >= 2) {
          const startIdx = Math.floor((southWall.length - 2) / 2);
          const f1 = southWall[startIdx]!;
          const f2 = southWall[startIdx + 1]!;
          if (grid[f1.y]![f1.x]!.type === 'floor' && grid[f2.y]![f2.x]!.type === 'floor') {
            place(f1.x, f1.y, 'sofa');
            place(f2.x, f2.y, 'sofa');
          } else {
            // Try single sofa
            for (const f of southWall) {
              if (grid[f.y]![f.x]!.type === 'floor') {
                place(f.x, f.y, 'sofa');
                break;
              }
            }
          }
        } else if (southWall.length >= 1) {
          for (const f of southWall) {
            if (grid[f.y]![f.x]!.type === 'floor') {
              place(f.x, f.y, 'sofa');
              break;
            }
          }
        } else {
          // Find first remaining floor tile
          for (const f of floors) {
            if (grid[f.y]![f.x]!.type === 'floor') {
              place(f.x, f.y, 'sofa');
              break;
            }
          }
        }
        break;
      }
      case 'infra': {
        // Server racks in rows
        let rackCount = 0;
        for (const f of floors) {
          if (rackCount >= Math.min(4, Math.floor(floors.length / 2))) break;
          if (grid[f.y]![f.x]!.type === 'floor') {
            place(f.x, f.y, 'server_rack');
            rackCount++;
          }
        }
        // Stairs for vertical circulation hint (decorative)
        if (floors.length > 3) {
          place(floors[floors.length - 1]!.x, floors[floors.length - 1]!.y, 'stairs');
        }
        break;
      }
      case 'reception': {
        // Reception desk at center
        const centerIdx = Math.floor(floors.length / 2);
        place(floors[centerIdx]!.x, floors[centerIdx]!.y, 'reception');
        // Windows live on actual WALL tiles — converting inner floor tiles
        // to 'window' rendered as wall-height glass blocks mid-room.
        placeWallWindows(grid, room, gridW, gridH);
        // Planters flanking reception
        const flanks = floors.filter(
          (f) =>
            Math.abs(f.x - floors[centerIdx]!.x) <= 1 &&
            Math.abs(f.y - floors[centerIdx]!.y) <= 1 &&
            !(f.x === floors[centerIdx]!.x && f.y === floors[centerIdx]!.y),
        );
        for (const f of flanks.slice(0, 2)) {
          if (grid[f.y]![f.x]!.type === 'floor') place(f.x, f.y, 'planter');
        }
        break;
      }
      case 'biophilic': {
        // Planters in loose rows (every 3rd free tile keeps walkways visible)
        for (let i = 0; i < floors.length; i += 3) {
          const f = floors[i]!;
          if (grid[f.y]![f.x]!.type === 'floor') place(f.x, f.y, 'planter');
        }
        // Windows on actual wall tiles (see reception note)
        placeWallWindows(grid, room, gridW, gridH);
        // Sofa for relaxing
        if (floors.length > 4) {
          place(floors[2]!.x, floors[2]!.y, 'sofa');
        }
        break;
      }
    }
  }
}

/** Convert every other tile of a room's north and west walls (the faces the
 *  iso camera sees) into windows. Corners and non-wall tiles (doors, vents)
 *  are left alone. */
function placeWallWindows(
  grid: LocalTile[][],
  room: LocalRoom,
  gridW: number,
  gridH: number,
): void {
  const candidates: Array<{ x: number; y: number }> = [];
  for (let x = room.x + 1; x < room.x + room.width - 1; x += 2) {
    candidates.push({ x, y: room.y });
  }
  for (let y = room.y + 1; y < room.y + room.height - 1; y += 2) {
    candidates.push({ x: room.x, y });
  }
  for (const c of candidates) {
    if (!inBounds(c.x, c.y, gridW, gridH)) continue;
    const tile = grid[c.y]![c.x]!;
    if (tile.type === 'wall') tile.type = 'window';
  }
}

// ─── Corridor Decoration (Phase 5) ─────────────────────────────────────────────
export function decorateCorridors(grid: LocalTile[][], gridW: number, gridH: number): void {
  // Place planters in corridor corners and wall-adjacent path tiles
  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      const tile = grid[y]![x]!;
      if (tile.type !== 'path') continue;

      // Count adjacent walls (corner detection)
      let wallNeighbors = 0;
      const dirs = [
        { dx: 0, dy: -1 },
        { dx: 0, dy: 1 },
        { dx: -1, dy: 0 },
        { dx: 1, dy: 0 },
      ];
      for (const { dx, dy } of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (inBounds(nx, ny, gridW, gridH)) {
          const nt = grid[ny]![nx]!;
          if (nt.type === 'wall') wallNeighbors++;
        }
      }

      // Corner planter: 2+ walls adjacent + pseudo-random
      if (wallNeighbors >= 2 && (x * 7 + y * 3) % 5 === 0) {
        tile.type = 'planter';
        continue;
      }

      // Wall-line planter: every 6th path tile next to a wall
      if (wallNeighbors === 1 && (x * 13 + y * 11) % 7 === 0) {
        tile.type = 'planter';
        continue;
      }

      // NOTE: corridors used to sprinkle 'window' tiles on open path cells
      // ("glass hallway"), but a window tile renders as a wall-height glass
      // block — in the middle of a corridor it read as floating debris.
    }
  }
}
