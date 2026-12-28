// Runs every check in this repository. CI calls this and nothing else.
// Run: npm run check

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const checks = ['check-contrast.mjs', 'check-page.mjs'];

let failed = 0;
for (const script of checks) {
  const result = spawnSync(process.execPath, [path.join(here, script)], { stdio: 'inherit' });
  if (result.status !== 0) failed += 1;
}
if (failed) {
  console.log(`${failed} of ${checks.length} checks failed.`);
  process.exit(1);
}
console.log(`All ${checks.length} checks passed.`);
