// Writes the state file that opens RepoCiv on a folder with all its repos already
// selected, so a fresh machine skips the first-run wizard. Used by `npm run demo`,
// scripts/e2e-ci-sim.sh and the CI e2e job.
//
//   node scripts/seed-demo-state.mjs <map root> <state file>
import { readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [rootArg, stateFile] = process.argv.slice(2);
if (!rootArg || !stateFile) {
  console.error('usage: node scripts/seed-demo-state.mjs <map root> <state file>');
  process.exit(1);
}
const root = resolve(rootArg);
const selectedRepoPaths = readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
  .map((d) => `${root}/${d.name}`)
  .sort();
const now = new Date().toISOString();
writeFileSync(
  stateFile,
  JSON.stringify(
    {
      version: 1,
      activeRoot: root,
      roots: { [root]: { selectedRepoPaths, addedAt: now, lastSeen: now } },
    },
    null,
    2,
  ),
);
