// Names in a Live Set are untrusted text: track names, clip names, device names, file names.
// They are printed and never interpreted. Before printing, the characters that could move the
// cursor, start a new line or reorder the text on screen are taken out.

// Control characters (C0, DEL, C1), the line and paragraph separators, and the bidirectional
// embedding, override and isolate marks.
const UNSAFE = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;

/** The text with control characters removed, cut to `max` characters. */
export function printable(text: string | null | undefined, max = 80): string {
  const clean = String(text ?? '').replace(UNSAFE, '').trim();
  const characters = Array.from(clean);
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : clean;
}

/** The text in double quotes, safe to print. A double quote inside it becomes a single quote. */
export function quoted(text: string | null | undefined, max = 80): string {
  return `"${printable(text, max).replaceAll('"', "'")}"`;
}
