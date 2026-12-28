// The three candidate marks, drawn from numbers on a 48-unit grid.
// Each function returns the inner SVG for given colours, so the same geometry
// gives the two-colour mark, the one-colour mark and the small sizes.

const f = (n) => Number(n.toFixed(2));

// A · Lacquer: a groove that unwinds into a straight line and ends in a point.
// Sizes of 24 px and under use a heavier line with half a turn less.
function lacquer({ line, point, small }) {
  const p = small
    ? { r0: 5.2, R: 15, turns: 1.25, stroke: 5, cx: 19.5, cy: 26.5, tail: 36.5, dot: 5, dotX: 39.5 }
    : { r0: 3.4, R: 15, turns: 1.75, stroke: 3.7, cx: 19.5, cy: 26.1, tail: 37, dot: 4.1, dotX: 40.4 };
  const hold = 0.25; // the last quarter turn keeps its radius, so it meets the tail without a kink
  const pitch = (p.R - p.r0) / (p.turns - hold);
  const pts = [];
  for (let deg = p.turns * 360; deg >= 0; deg -= 4) {
    const u = deg / 360;
    const r = u <= hold ? p.R : p.R - pitch * (u - hold);
    const a = ((270 - deg) * Math.PI) / 180; // ends at the top, moving right
    pts.push(`${f(p.cx + r * Math.cos(a))} ${f(p.cy + r * Math.sin(a))}`);
  }
  const y = f(p.cy - p.R);
  return (
    `<path d="M${pts.join('L')}H${p.tail}" fill="none" stroke="${line}" stroke-width="${p.stroke}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<circle cx="${p.dotX}" cy="${y}" r="${p.dot}" fill="${point}"/>`
  );
}

// B · Offbeat: nine beats on a grid, one of them late.
function offbeat({ line, point }) {
  const s = 9;
  const xs = [4, 17.5, 31];
  const ys = [6, 19.5, 33];
  let out = '';
  ys.forEach((y, row) =>
    xs.forEach((x, col) => {
      const late = row === 1 && col === 2;
      out += `<rect x="${late ? x + 5 : x}" y="${y}" width="${s}" height="${s}" rx="1.5" fill="${late ? point : line}"/>`;
    }),
  );
  return out;
}

// C · Keeper: three lines run together at one point and leave as one.
function keeper({ line, point, small }) {
  const w = small ? 5.6 : 4.4;
  const attrs = `fill="none" stroke="${line}" stroke-width="${w}" stroke-linecap="round"`;
  return (
    `<path d="M4.5 10H12C21 10 20 24 29 24M4.5 38H12C21 38 20 24 29 24M4.5 24H43.5" ${attrs}/>` +
    `<circle cx="31" cy="24" r="${small ? 7.4 : 6.4}" fill="${point}"/>`
  );
}

const draw = { a: lacquer, b: offbeat, c: keeper };

export function mark(id, { size, line, point, title }) {
  const inner = draw[id]({ line, point, small: size <= 24 });
  const label = title ? `role="img" aria-label="${title}"` : 'aria-hidden="true"';
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 48 48" ${label}>${inner}</svg>`;
}
