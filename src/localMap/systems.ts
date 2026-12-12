// ─── RepoCiv — Local map systems: power grid, rest areas, temperature ────────

import type {
  LocalRoom,
  LocalTile,
  LocalTileType,
  PowerGrid,
  PowerSource,
  PowerConsumer,
  LocalRestArea,
  RoomClimate,
  ClimateDevice,
  Vent,
} from '../types.ts';
import {
  WALL_THICKNESS,
  CONDUIT_SPACING,
  GENERATOR_WATTS,
  BATTERY_STORED,
  SOLAR_WATTS,
  HEATER_WATTS,
  COOLER_WATTS,
  DEFAULT_TARGET_TEMP,
} from './constants.ts';
import { inBounds } from './layout.ts';

// ─── Power System Placement ───────────────────────────────────────────────────
interface PowerSystemResult {
  powerGrid: PowerGrid;
  powerSources: PowerSource[];
  powerConsumers: PowerConsumer[];
}

export function placePowerSystem(
  grid: LocalTile[][],
  rooms: LocalRoom[],
  gridW: number,
  gridH: number,
): PowerSystemResult {
  const conduits = new Set<string>();
  const sources: PowerSource[] = [];
  const consumers: PowerConsumer[] = [];

  // 1. Place conduits along corridors (horizontal lines every CONDUIT_SPACING tiles)
  for (let y = 0; y < gridH; y += CONDUIT_SPACING) {
    for (let x = 0; x < gridW; x++) {
      if (!inBounds(x, y, gridW, gridH)) continue;
      const tile = grid[y]![x]!;
      if (tile.type === 'path' || tile.type === 'floor') {
        conduits.add(`${x},${y}`);
        // Only change visual type if it's path/floor (don't overwrite walls/doors)
        if (tile.type === 'path' || tile.type === 'floor') {
          tile.type = 'conduit';
        }
      }
    }
  }

  // 2. Vertical conduits connecting rooms to main horizontal lines
  for (const room of rooms) {
    const roomCenterX = room.x + Math.floor(room.width / 2);
    const roomCenterY = room.y + Math.floor(room.height / 2);

    // Find nearest horizontal conduit line
    let nearestConduitY = 0;
    let minDist = gridH;
    for (let y = 0; y < gridH; y += CONDUIT_SPACING) {
      const dist = Math.abs(y - roomCenterY);
      if (dist < minDist) {
        minDist = dist;
        nearestConduitY = y;
      }
    }

    // Vertical conduit from room to main line
    const startY = Math.min(roomCenterY, nearestConduitY);
    const endY = Math.max(roomCenterY, nearestConduitY);
    for (let y = startY; y <= endY; y++) {
      if (inBounds(roomCenterX, y, gridW, gridH)) {
        const tile = grid[y]![roomCenterX]!;
        conduits.add(`${roomCenterX},${y}`);
        if (tile.type === 'floor' || tile.type === 'path') {
          tile.type = 'conduit';
        }
      }
    }

    // 3. Place power source in each room (generator/battery/solar based on room type)
    const sourceType = pickPowerSourceType(room);
    const sourceX = room.x + 1; // Just inside wall
    const sourceY = room.y + 1;
    if (inBounds(sourceX, sourceY, gridW, gridH)) {
      const tile = grid[sourceY]![sourceX]!;
      if (tile.type === 'floor') {
        tile.type = 'power_source';
        sources.push({
          id: `src-${room.id}`,
          tileX: sourceX,
          tileY: sourceY,
          type: sourceType,
          outputWatts: getSourceWatts(sourceType),
          fuel: sourceType === 'generator' ? 100 : undefined,
        });
        // Connect source to room's conduit
        connectToConduit(grid, conduits, sourceX, sourceY, roomCenterX, roomCenterY, gridW, gridH);
      }
    }

    // 4. Place power consumers for each workbench in this room
    for (const wb of room.workbenches) {
      // Find workbench tile position
      let wbX = -1,
        wbY = -1;
      for (let ry = room.y + WALL_THICKNESS; ry < room.y + room.height - WALL_THICKNESS; ry++) {
        for (let rx = room.x + WALL_THICKNESS; rx < room.x + room.width - WALL_THICKNESS; rx++) {
          if (inBounds(rx, ry, gridW, gridH)) {
            const tile = grid[ry]![rx]!;
            if (tile.workbench?.id === wb.id) {
              wbX = rx;
              wbY = ry;
              break;
            }
          }
        }
        if (wbX !== -1) break;
      }
      if (wbX !== -1) {
        consumers.push({
          id: `cons-${wb.id}`,
          tileX: wbX,
          tileY: wbY,
          watts: wb.isTest ? 50 : 100, // tests use less power
          required: true,
          roomId: room.id,
        });
      }
    }
  }

  // Calculate totals
  let generatedWatts = 0;
  for (const src of sources) generatedWatts += src.outputWatts;
  let consumedWatts = 0;
  for (const cons of consumers) consumedWatts += cons.watts;

  const powerGrid: PowerGrid = {
    conduits,
    sources,
    consumers,
    storedWatts: sources.find((s) => s.type === 'battery')?.fuel ? BATTERY_STORED : 0,
    generatedWatts,
    consumedWatts,
  };

  return { powerGrid, powerSources: sources, powerConsumers: consumers };
}

function pickPowerSourceType(room: LocalRoom): 'generator' | 'battery' | 'solar' | 'wind' {
  const name = room.folderName.toLowerCase();
  // Heuristic: src/ = generator, docs/ = solar, tests/ = wind, others = battery
  if (name === 'src' || name === 'lib' || name === 'app') return 'generator';
  if (name === 'docs' || name === 'doc') return 'solar';
  if (name === 'test' || name === 'tests' || name === 'spec') return 'wind';
  return 'battery';
}

function getSourceWatts(type: 'generator' | 'battery' | 'solar' | 'wind'): number {
  switch (type) {
    case 'generator':
      return GENERATOR_WATTS;
    case 'battery':
      return 0; // batteries store, don't generate
    case 'solar':
      return SOLAR_WATTS;
    case 'wind':
      return SOLAR_WATTS;
  }
}

function connectToConduit(
  grid: LocalTile[][],
  conduits: Set<string>,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  gridW: number,
  gridH: number,
): void {
  // L-shaped path: horizontal then vertical
  let x = fromX;
  let y = fromY;

  // Horizontal
  while (x !== toX) {
    x += x < toX ? 1 : -1;
    if (inBounds(x, y, gridW, gridH)) {
      const tile = grid[y]![x]!;
      if (tile.type === 'floor' || tile.type === 'path') {
        tile.type = 'conduit';
        conduits.add(`${x},${y}`);
      }
    }
  }
  // Vertical
  while (y !== toY) {
    y += y < toY ? 1 : -1;
    if (inBounds(x, y, gridW, gridH)) {
      const tile = grid[y]![x]!;
      if (tile.type === 'floor' || tile.type === 'path') {
        tile.type = 'conduit';
        conduits.add(`${x},${y}`);
      }
    }
  }
}

// ─── Rest Areas Placement (Office Redesign) ────────────────────────────────────
export function placeRestAreas(
  grid: LocalTile[][],
  rooms: LocalRoom[],
  gridW: number,
  gridH: number,
): LocalRestArea[] {
  const restAreas: LocalRestArea[] = [];

  for (const room of rooms) {
    const zone = room.zoneType ?? 'team_cluster';

    // Office-style rest areas: sofas in break rooms, phone booths in focus rooms
    const isBreak = zone === 'break';
    const isFocus = zone === 'focus';
    const isBedroom =
      room.folderName.toLowerCase() === 'bedroom' ||
      room.folderName.toLowerCase() === 'barracks' ||
      room.folderName.toLowerCase() === 'sleep' ||
      room.folderName.toLowerCase() === 'rest';
    const isSmallRoom = room.workbenches.length <= 2 && room.width * room.height <= 36;

    if (!isBreak && !isFocus && !isBedroom && !isSmallRoom) continue;

    // Collect rest tile positions
    const restTiles: Array<{ x: number; y: number }> = [];

    if (isBreak || isBedroom || isSmallRoom) {
      // Use existing sofa tiles in break rooms, or place beds in bedrooms
      const targetType: LocalTileType = isBreak ? 'sofa' : 'bed';

      // Scan room interior for target tiles (already placed by furnishing) or floor tiles
      for (let ry = room.y + WALL_THICKNESS; ry < room.y + room.height - WALL_THICKNESS; ry++) {
        for (let rx = room.x + WALL_THICKNESS; rx < room.x + room.width - WALL_THICKNESS; rx++) {
          if (!inBounds(rx, ry, gridW, gridH)) continue;
          const tile = grid[ry]![rx]!;
          if (tile.type === targetType) {
            restTiles.push({ x: rx, y: ry });
          }
        }
      }

      // Fallback: if no target tiles found, place beds on floor tiles (legacy behavior)
      if (restTiles.length === 0 && !isBreak) {
        const innerX0 = room.x + WALL_THICKNESS;
        const innerY0 = room.y + WALL_THICKNESS;
        const innerX1 = room.x + room.width - WALL_THICKNESS - 1;
        const innerY1 = room.y + room.height - WALL_THICKNESS - 1;
        const innerW = innerX1 - innerX0 + 1;
        const innerH = innerY1 - innerY0 + 1;

        const maxBeds = isBedroom ? Math.max(2, Math.floor(Math.min(innerW, innerH) / 2)) : 1;

        if (innerW >= innerH) {
          for (let i = 0; i < maxBeds && innerX0 + i * 2 + 1 <= innerX1; i++) {
            const bx = innerX0 + i * 2 + 1;
            const by = innerY1;
            if (inBounds(bx, by, gridW, gridH) && grid[by]?.[bx]?.type === 'floor') {
              grid[by][bx].type = 'bed';
              restTiles.push({ x: bx, y: by });
            }
          }
        } else {
          for (let i = 0; i < maxBeds && innerY0 + i * 2 + 1 <= innerY1; i++) {
            const bx = innerX1;
            const by = innerY0 + i * 2 + 1;
            if (inBounds(bx, by, gridW, gridH) && grid[by]?.[bx]?.type === 'floor') {
              grid[by][bx].type = 'bed';
              restTiles.push({ x: bx, y: by });
            }
          }
        }
      }
    }

    if (isFocus) {
      // Use phone_booth tiles as rest areas (focus pods)
      for (let ry = room.y + WALL_THICKNESS; ry < room.y + room.height - WALL_THICKNESS; ry++) {
        for (let rx = room.x + WALL_THICKNESS; rx < room.x + room.width - WALL_THICKNESS; rx++) {
          if (!inBounds(rx, ry, gridW, gridH)) continue;
          const tile = grid[ry]![rx]!;
          if (tile.type === 'phone_booth') {
            restTiles.push({ x: rx, y: ry });
          }
        }
      }
    }

    if (restTiles.length > 0) {
      restAreas.push({
        id: `rest-${room.id}`,
        roomId: room.id,
        tiles: restTiles,
        recoveryRate: 10, // fatigue per second
        capacity: restTiles.length,
        unitsInside: [],
      });
    }
  }

  return restAreas;
}

// ─── Temperature System Placement ─────────────────────────────────────────────
export function placeTemperatureSystem(
  grid: LocalTile[][],
  rooms: LocalRoom[],
  gridW: number,
  gridH: number,
): Map<string, RoomClimate> {
  const roomClimates = new Map<string, RoomClimate>();

  for (const room of rooms) {
    const name = room.folderName.toLowerCase();

    // Decide climate devices based on room type
    let hasHeater = false;
    let hasCooler = false;
    const isServerRoom = name === 'server' || name === 'servers' || name === 'data';
    const isColdStorage = name === 'archive' || name === 'archives' || name === 'cold';
    const isHotRoom = name === 'build' || name === 'dist' || name === 'out' || isServerRoom;
    const isLivingSpace =
      name === 'bedroom' || name === 'barracks' || name === 'living' || name === 'lounge';

    if (isColdStorage) hasCooler = true;
    else if (isHotRoom)
      hasCooler = true; // servers need cooling
    else if (isLivingSpace) {
      hasHeater = true;
      hasCooler = true;
    } // comfort
    else if (Math.random() < 0.3) {
      hasHeater = true;
      hasCooler = true;
    } // random climate control

    const heaters: ClimateDevice[] = [];
    const coolers: ClimateDevice[] = [];
    const vents: Vent[] = [];

    const innerX0 = room.x + WALL_THICKNESS;
    const innerY0 = room.y + WALL_THICKNESS;
    const innerX1 = room.x + room.width - WALL_THICKNESS - 1;
    const innerY1 = room.y + room.height - WALL_THICKNESS - 1;

    // Place heater on one wall
    if (hasHeater) {
      const hx = innerX0;
      const hy = innerY0 + Math.floor((innerY1 - innerY0) / 2);
      if (inBounds(hx, hy, gridW, gridH) && grid[hy]?.[hx]?.type === 'floor') {
        grid[hy][hx].type = 'heater';
        const consumerId = `cons-heater-${room.id}`;
        heaters.push({
          id: `heater-${room.id}`,
          tileX: hx,
          tileY: hy,
          type: 'heater',
          powerWatts: HEATER_WATTS,
          powerConsumerId: consumerId,
        });
      }
    }

    // Place cooler on opposite wall
    if (hasCooler) {
      const cx = innerX1;
      const cy = innerY0 + Math.floor((innerY1 - innerY0) / 2);
      if (inBounds(cx, cy, gridW, gridH) && grid[cy]?.[cx]?.type === 'floor') {
        grid[cy][cx].type = 'cooler';
        const consumerId = `cons-cooler-${room.id}`;
        coolers.push({
          id: `cooler-${room.id}`,
          tileX: cx,
          tileY: cy,
          type: 'cooler',
          powerWatts: COOLER_WATTS,
          powerConsumerId: consumerId,
        });
      }
    }

    // Place vents on walls connecting to adjacent rooms (for heat transfer)
    // Find adjacent rooms and place vents on shared walls
    for (const otherRoom of rooms) {
      if (otherRoom.id === room.id) continue;

      // Check if rooms are adjacent horizontally
      const horizontalAdjacent =
        (room.x + room.width === otherRoom.x || otherRoom.x + otherRoom.width === room.x) &&
        !(room.y + room.height <= otherRoom.y || otherRoom.y + otherRoom.height <= room.y);

      // Check if rooms are adjacent vertically
      const verticalAdjacent =
        (room.y + room.height === otherRoom.y || otherRoom.y + otherRoom.height === room.y) &&
        !(room.x + room.width <= otherRoom.x || otherRoom.x + otherRoom.width <= room.x);

      if (horizontalAdjacent || verticalAdjacent) {
        // Place vent on shared wall
        let vx = -1,
          vy = -1;
        if (horizontalAdjacent) {
          // Vent on vertical shared wall
          vx = room.x + room.width === otherRoom.x ? room.x + room.width - 1 : room.x;
          vy = Math.max(room.y + WALL_THICKNESS, otherRoom.y + WALL_THICKNESS);
        } else if (verticalAdjacent) {
          // Vent on horizontal shared wall
          vy = room.y + room.height === otherRoom.y ? room.y + room.height - 1 : room.y;
          vx = Math.max(room.x + WALL_THICKNESS, otherRoom.x + WALL_THICKNESS);
        }

        if (vx !== -1 && inBounds(vx, vy, gridW, gridH)) {
          const tile = grid[vy]?.[vx];
          if (tile != null && tile.type === 'wall') {
            tile.type = 'vent';
            vents.push({
              id: `vent-${room.id}-${otherRoom.id}`,
              tileX: vx,
              tileY: vy,
              connectedRoomId: otherRoom.id,
              open: true,
            });
          }
        }
      }
    }

    roomClimates.set(room.id, {
      roomId: room.id,
      temperature: DEFAULT_TARGET_TEMP,
      targetTemperature: DEFAULT_TARGET_TEMP,
      heaters,
      coolers,
      vents,
    });
  }

  return roomClimates;
}
