// Height steps per terrain, shared by the 2D and 3D maps.
import { type Terrain } from './types.ts';

/** Relative height steps per terrain type for extruded tiles. */
export function terrainElevation(terrain: Terrain): number {
  switch (terrain) {
    case 'mountain':
      return 3;
    case 'hills':
      return 2;
    case 'forest':
      return 1;
    case 'ocean':
      return -1;
    default:
      return 0;
  }
}
