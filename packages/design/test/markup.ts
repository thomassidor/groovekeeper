// Markup as lines, so that two ways of writing the same thing come out alike: what React gives, and what the
// scripts that draw docs/identity.html give.

// What the components have and the drawings lack: they can be reached and worked by keyboard, and say so to a
// screen reader. Tested below by themselves.
// `data-gk` is a name the app's tests find a part by.
export const added: ReadonlySet<string> = new Set(['tabindex', 'aria-pressed', 'aria-disabled', 'data-gk']);

const decode = (text: string): string =>
  text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

// One line for each tag and each piece of text, so that two ways of writing the same thing come out alike: the
// attributes in order of their names, the classes in order, `<x/>` as `<x></x>`, entities as their characters.
export function lines(html: string, ignore: ReadonlySet<string> = added): string[] {
  const out: string[] = [];
  const token = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let rest = 0;
  for (const m of html.matchAll(token)) {
    if (m.index !== rest) throw new Error(`Can't read the markup at ${rest}: ${html.slice(rest, rest + 40)}`);
    rest = m.index + m[0].length;
    if (m[1]) {
      out.push(`</${m[1]}>`);
    } else if (m[2]) {
      const attributes: string[] = [];
      for (const a of (m[3] ?? '').matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) {
        const name = a[1]!;
        if (ignore.has(name)) continue;
        let value = decode(a[2] ?? '');
        if (name === 'class') value = value.split(/\s+/).filter(Boolean).sort().join(' ');
        if (name === 'style')
          value = value
            .split(';')
            .map((part) => part.trim().replace(/\s*:\s*/, ':'))
            .filter(Boolean)
            .join(';');
        if (name === 'class' && !value) continue;
        attributes.push(`${name}="${value}"`);
      }
      out.push(`<${m[2]}${attributes.sort().map((a) => ` ${a}`).join('')}>`);
      if (m[4]) out.push(`</${m[2]}>`);
    } else if (m[5]!.trim()) {
      // Space between two tags, as a script's template has it, is not a word
      out.push(decode(m[5]!).trim());
    }
  }
  if (rest !== html.length) throw new Error(`Can't read the markup at ${rest}`);
  return out;
}
