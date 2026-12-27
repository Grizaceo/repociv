import type { City } from '../types.ts';

// 4 levels (0-3) driven by completed building count.
//   0: no buildings complete (hamlet)
//   1: 1-2 buildings complete (village)
//   2: 3-5 buildings complete (town)
//   3: 6+ buildings complete (city)
export function cityLevel(city: City): number {
  const completed = (city.buildings ?? []).filter((b) => b.state === 'complete').length;
  if (completed >= 6) return 3;
  if (completed >= 3) return 2;
  if (completed >= 1) return 1;
  return 0;
}
