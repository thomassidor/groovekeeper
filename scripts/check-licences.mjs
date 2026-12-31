// Fails when a dependency's licence isn't one the project accepts, or when a dependency the project names itself
// isn't recorded in THIRD_PARTY.md (SPEC section 14).
//
//   - npm packages: every package in package-lock.json must have a licence on the list below. Every package named in
//     a package.json of this repository (the root and the workspaces) must be named in THIRD_PARTY.md.
//   - git submodules: every one in .gitmodules must be named in THIRD_PARTY.md, by its path.
//   - what CMake fetches for the engine: every FetchContent_Declare in engine/CMakeLists.txt must be named in
//     THIRD_PARTY.md, by the name it is declared under, and must pin what it fetches: a checksum or a tag.
//
// The list holds licences that may be combined with AGPL-3.0 in what is shipped. A new one is added here only
// after it has been read and found compatible.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ACCEPTED = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BSL-1.0', 'Zlib', 'CC0-1.0', 'Unlicense',
  // Blue Oak Model License 1.0.0, read on 2026-12-28: everything is allowed; the one condition is to pass on the
  // licence text or a link to it. It came in with graceful-fs, which only helps to download Electron.
  'BlueOak-1.0.0',
  // Read on 2026-12-31, when electron-builder came in. Neither is shipped: both help to make the installers.
  // Python-2.0 (argparse, through js-yaml): the Python Software Foundation's licence. Everything is allowed; the
  // condition is to keep its notice. The FSF lists it as compatible with the GPL.
  // WTFPL (truncate-utf8-bytes, through sanitize-filename): everything is allowed, without a condition.
  'Python-2.0', 'WTFPL',
  'MPL-2.0', 'LGPL-2.1-or-later', 'LGPL-3.0-or-later', 'GPL-3.0-or-later', 'GPL-3.0-only', 'AGPL-3.0-only', 'AGPL-3.0-or-later',
]);
// "(MIT OR Apache-2.0)": one accepted choice is enough. "MIT AND ISC": all of them.
function accepted(expression) {
  const text = String(expression || '').replace(/[()]/g, ' ').trim();
  if (!text) return false;
  return text.split(/\s+OR\s+/).some((choice) => choice.split(/\s+AND\s+/).every((id) => ACCEPTED.has(id.trim())));
}

const problems = [];
const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
const thirdParty = readFileSync(join(root, 'THIRD_PARTY.md'), 'utf8');
const recorded = (name) => new RegExp(`(^|[^A-Za-z0-9@/_-])${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([^A-Za-z0-9/_-]|$)`, 'm').test(thirdParty);

// npm
let packages = 0;
const counts = {};
if (existsSync(join(root, 'package-lock.json'))) {
  const lock = read('package-lock.json');
  for (const [path, entry] of Object.entries(lock.packages || {})) {
    if (!path.includes('node_modules/') || entry.link) continue;
    packages++;
    let licence = entry.license;
    if (!licence) {
      const own = join(root, path, 'package.json');
      if (existsSync(own)) licence = JSON.parse(readFileSync(own, 'utf8')).license;
    }
    counts[licence || 'none'] = (counts[licence || 'none'] || 0) + 1;
    if (!accepted(licence)) problems.push(`${path.split('node_modules/').pop()}: licence "${licence || 'none stated'}" is not on the accepted list`);
  }
}
const manifests = ['package.json'];
for (const folder of ['packages', 'apps']) {
  if (!existsSync(join(root, folder))) continue;
  for (const name of readdirSync(join(root, folder))) if (existsSync(join(root, folder, name, 'package.json'))) manifests.push(`${folder}/${name}/package.json`);
}
const own = new Set(manifests.map((m) => read(m).name));
const named = new Set();
for (const m of manifests) {
  const p = read(m);
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) for (const name of Object.keys(p[group] || {})) if (!own.has(name)) named.add(name);
}
for (const name of named) if (!recorded(name)) problems.push(`${name} is a dependency but has no entry in THIRD_PARTY.md`);

// git submodules
const submodules = [];
if (existsSync(join(root, '.gitmodules'))) {
  for (const m of readFileSync(join(root, '.gitmodules'), 'utf8').matchAll(/^\s*path\s*=\s*(.+)$/gm)) submodules.push(m[1].trim());
  for (const path of submodules) if (!thirdParty.includes(path)) problems.push(`the submodule ${path} has no entry in THIRD_PARTY.md`);
}

// fetched by CMake
const fetched = [];
if (existsSync(join(root, 'engine/CMakeLists.txt'))) {
  const cmake = readFileSync(join(root, 'engine/CMakeLists.txt'), 'utf8').replace(/#.*$/gm, '');
  for (const m of cmake.matchAll(/FetchContent_Declare\s*\(\s*([A-Za-z0-9_.-]+)([^)]*)\)/g)) {
    fetched.push(m[1]);
    if (!thirdParty.includes(`\`${m[1]}\``)) problems.push(`CMake fetches ${m[1]}, which has no entry in THIRD_PARTY.md (name it there as \`${m[1]}\`)`);
    if (!/URL_HASH\s+SHA256=[0-9a-f]{64}/.test(m[2]) && !/GIT_TAG\s+\S+/.test(m[2])) problems.push(`CMake fetches ${m[1]} without a checksum or a tag`);
  }
}

if (problems.length) {
  for (const p of problems) console.log(`FAIL licences: ${p}`);
  process.exit(1);
}
const summary = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} ${n}`).join(', ');
console.log(`ok licences: ${packages} npm packages (${summary || 'none'}), ${named.size} named in THIRD_PARTY.md, ${submodules.length} submodules, ${fetched.length} fetched by CMake.`);
