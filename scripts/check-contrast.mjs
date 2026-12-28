// Checks every colour pair the identity directions use against SPEC Appendix B:
// text at least 4.5:1, signs and outlines at least 3:1.
// Run: node scripts/check-contrast.mjs [--all]   (--all also lists the pairs that pass)

import { contrast } from './lib/color.mjs';
import { directions, pairs, pagePairs } from './directions/data.mjs';

const showAll = process.argv.includes('--all');
let failed = 0;
let checked = 0;

function run(title, list) {
  const rows = list.map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }));
  const bad = rows.filter((r) => r.ratio < r.min);
  checked += rows.length;
  failed += bad.length;
  const closest = rows.reduce((a, b) => (a.ratio / a.min < b.ratio / b.min ? a : b));
  console.log(
    `${bad.length ? 'FAIL' : 'ok  '} ${title}: ${rows.length} pairs, ` +
      `closest ${closest.fgName} on ${closest.bgName} ${closest.ratio.toFixed(2)}:1 (needs ${closest.min})`,
  );
  for (const r of showAll ? rows : bad) {
    const mark = r.ratio < r.min ? '  FAIL' : '      ';
    console.log(
      `${mark} ${r.fgName.padEnd(14)} ${r.fg} on ${r.bgName.padEnd(14)} ${r.bg}  ` +
        `${r.ratio.toFixed(2).padStart(5)}:1  needs ${r.min} (${r.what})`,
    );
  }
}

run('page', pagePairs());
for (const d of directions) run(`${d.id.toUpperCase()} ${d.name}`, pairs(d));

console.log(`${checked} pairs checked, ${failed} failed.`);
process.exit(failed ? 1 : 0);
