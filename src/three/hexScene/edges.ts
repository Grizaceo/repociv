// ─── RepoCiv — Hex edge helpers shared by the terrain layers ─────────────────

/** Edge index (corner pair e, e+1 with flat-top corners at 60i°) facing
 *  AXIAL_DIRECTIONS[k]. Edge i is centered at 60i+30°; the direction angles
 *  are 30°, −30°, −90°, 210°, 150°, 90° respectively. Passing the direction
 *  index straight through as an edge index (the old behavior) put territory
 *  borders and foam on the wrong side of the hex for 5 of 6 directions. */
export const DIR_TO_EDGE = [0, 5, 4, 3, 2, 1] as const;
