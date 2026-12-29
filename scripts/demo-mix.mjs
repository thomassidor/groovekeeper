// Runs the check of M4 slowly enough to watch: the app's window opens, a script of commands builds a mix of a
// made-up song in it step by step, and the window stays open for a while at the end.
//
//   npm run demo:mix            two seconds for each step, the window stays for a minute
//   npm run demo:mix -- 800 20  0.8 seconds for each step, the window stays for 20 seconds
//
// Nothing is heard: the engine plays on a clock in place of the sound card, as in every test. The film of it is
// kept as apps/desktop/out/video/<system>/mix.webm.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const number = (text, otherwise) => (Number.isFinite(Number(text)) && Number(text) >= 0 ? String(Number(text)) : otherwise);
const pace = number(process.argv[2], '2000');
const stay = number(process.argv[3], '60');

const built = spawnSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: join(root, 'apps', 'desktop'), stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);
const ran = spawnSync(process.execPath, [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'apps/desktop/test/mix.test.ts'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, GK_MIX_PACE: pace, GK_MIX_STAY: stay, GK_ENGINE_REQUIRED: '1' },
});
process.exit(ran.status ?? 1);
