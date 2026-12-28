// Runs every check. This is the one command CI will call: `npm run check`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const checks = ['check-tokens.mjs', 'check-contrast.mjs', 'check-tracks.mjs', 'check-brand.mjs', 'check-identity.mjs', 'check-licences.mjs', 'check-protocol.mjs'];
let failed = 0;
for (const name of checks) {
  if (!existsSync(join(here, name))) {
    console.log(`FAIL ${name} is missing`);
    failed++;
    continue;
  }
  const run = spawnSync(process.execPath, [join(here, name)], { stdio: 'inherit' });
  if (run.status !== 0) failed++;
}
console.log(failed ? `\n${failed} of ${checks.length} checks failed.` : `\nAll ${checks.length} checks passed.`);
process.exit(failed ? 1 : 0);
