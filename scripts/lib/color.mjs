// Colour arithmetic for the design checks. No dependencies.
// Contrast follows WCAG 2.x: relative luminance of sRGB, ratio (L1 + 0.05) / (L2 + 0.05).

export function parseHex(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]) {
  const h = (v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function linear(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex) {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// `amount` of `top` over `bottom`, in sRGB, as CSS color-mix(in srgb, ...) does it.
export function mix(top, bottom, amount) {
  const t = parseHex(top);
  const u = parseHex(bottom);
  return toHex(t.map((v, i) => v * amount + u[i] * (1 - amount)));
}
