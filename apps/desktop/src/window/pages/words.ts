// The words of the pages into a project and out of it: an import report as the three lists the page shows, times,
// sizes and dates. No part of this draws anything, so it is tested as it is.
import type { ImportReport, ReportItem } from '../../../../../packages/protocol/src/generated.ts';

export interface Line {
  text: string;
  more?: string;
}

/** The most lines one list of a report shows. The rest is counted in a last line. */
export const MOST_LINES = 60;

const NAMES: Record<string, [one: string, many: string]> = {
  track: ['Track', 'tracks'], clip: ['Clip', 'clips'], variant: ['Variant', 'variants'], section: ['Section', 'sections'], part: ['Part', 'parts'],
  file: ['File', 'files'], plugin: ['Plugin', 'plugins'], sends: ['Sends', 'tracks with sends'], tempo: ['Tempo', 'tempo changes'], master: ['Master', 'masters'],
  devices: ['Devices', 'tracks with devices of Live'], automation: ['Automation', 'tracks with automation'], sets: ['Sets', 'sets'], more: ['More', 'more'],
};
const one = (kind: string): string => NAMES[kind]?.[0] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
const many = (kind: string): string => NAMES[kind]?.[1] ?? `${kind}s`;

const listed = (names: string[], most = 6): string => {
  const shown = names.slice(0, most).join(', ');
  return names.length > most ? `${shown} and ${names.length - most} more` : shown;
};

/** One line for a thing: what it is and its name, and under it what there is to say of it. */
function single(item: ReportItem): Line {
  const line: Line = { text: item.name ? item.name : one(item.kind) };
  if (item.note) line.more = item.note;
  return line;
}

const capped = (lines: Line[], what: string): Line[] => (lines.length <= MOST_LINES ? lines : [...lines.slice(0, MOST_LINES - 1), { text: `And ${lines.length - MOST_LINES + 1} more ${what}` }]);

/**
 * A report as the page shows it. What was carried over is counted by kind, since most of it is as expected: a
 * line for the tracks, one for the clips. What was changed and what was left out is said thing by thing, with why.
 */
export function reportLines(report: ImportReport): { kept: Line[]; changed: Line[]; out: Line[] } {
  const kinds = new Map<string, ReportItem[]>();
  for (const item of report.carriedOver) kinds.set(item.kind, [...(kinds.get(item.kind) ?? []), item]);
  const kept: Line[] = [];
  for (const [kind, items] of kinds) {
    if (items.length === 1) {
      const item = items[0]!;
      kept.push(item.name ? { text: `${one(kind)}: ${item.name}`, ...(item.note ? { more: item.note } : {}) } : { text: item.note ? `${one(kind)}: ${item.note}` : one(kind) });
    } else {
      const names = items.map((item) => item.name).filter(Boolean);
      kept.push({ text: `${items.length} ${many(kind)}`, ...(names.length ? { more: listed(names) } : {}) });
    }
  }
  return { kept, changed: capped(report.changed.map(single), 'things that were changed'), out: capped(report.leftOut.map(single), 'things that were left out') };
}

/** Minutes and seconds, as "3:32". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** How big a stereo WAV file of this length is, in words. */
export function wavSize(seconds: number, sampleRate: number, bitDepth: 16 | 24 | 32): string {
  const megabytes = (seconds * sampleRate * 2 * (bitDepth / 8)) / 1_000_000;
  return megabytes < 10 ? `${megabytes.toFixed(1)} MB` : `${Math.round(megabytes)} MB`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When a project was last open: the time if that was today, the day if it was not, with the year if it was another one. */
export function opened(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const two = (n: number): string => String(n).padStart(2, '0');
  if (then.getFullYear() === now.getFullYear() && then.getMonth() === now.getMonth() && then.getDate() === now.getDate()) return `today ${two(then.getHours())}:${two(then.getMinutes())}`;
  const day = `${then.getDate()} ${MONTHS[then.getMonth()]}`;
  return then.getFullYear() === now.getFullYear() ? day : `${day} ${then.getFullYear()}`;
}

/** A role as a choice reads: with a capital. */
export const roleWord = (role: string): string => role.charAt(0).toUpperCase() + role.slice(1);

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What is said of the API key: whether one is kept, never the key. */
export function keyLine(runsOn: { hasKey: boolean; canKeep: boolean }): string {
  if (!runsOn.canKeep) return 'This computer offers the app no keychain, so a key cannot be kept here.';
  return runsOn.hasKey ? 'A key is kept, encrypted by this computer\u2019s keychain.' : 'No key is kept.';
}

/** What is said beside the switch that lets an AI from outside in. */
export function outsideLine(outside: { on: boolean; address: string | null; file: string | null; stage: string | null }): string {
  if (!outside.on) return 'Off. Nothing listens.';
  const work = outside.stage ? ` At work now: ${outside.stage}.` : '';
  return `On, at ${outside.address}. The address and its token are in ${outside.file}.${work}`;
}

/** What is said beside the button that scans for plugins. `places`: how many are searched; null for the system's own. */
export function scanLine(scan: { state: 'idle' | 'running' | 'done' | 'stopped' | 'failed'; looked: number; found: number; blocked: number; skipped: number; message: string | null }, places: number | null): string {
  const where = places === null ? 'The system\u2019s VST3 folders are searched.' : `${count(places, 'place is', 'places are')} searched, as GK_PLUGIN_FOLDERS says.`;
  const counted = [`looked at ${count(scan.looked, 'file')}`, `found ${count(scan.found, 'plugin')}`, ...(scan.blocked ? [`${scan.blocked} blocked`] : []), ...(scan.skipped ? [`${scan.skipped} left alone, blocked before`] : [])].join(' \u00b7 ');
  const said = scan.message ? ` ${scan.message}` : '';
  const first = counted.charAt(0).toUpperCase() + counted.slice(1);
  if (scan.state === 'running') return `Scanning: ${counted} so far.`;
  if (scan.state === 'done') return `${first}.${said}`;
  if (scan.state === 'stopped') return `Stopped. ${first}, and that is kept.`;
  if (scan.state === 'failed') return `The scan did not go through.${said}`;
  return `${where} A plugin is tested in its own process first.`;
}

/** How many settings a plugin has, and how many of them the AI is shown. */
export function settingsOf(plugin: { settings: number; shown: number | null }): string {
  return plugin.shown === null ? count(plugin.settings, 'setting') : `${plugin.shown} of ${count(plugin.settings, 'setting')}`;
}

/** What listening to a plugin found, in a few words: "Changes level and tone". */
export function heardLine(heard: readonly string[]): string {
  if (!heard.length) return 'Nothing heard from one setting alone';
  return `Changes ${heard.length === 1 ? heard[0] : `${heard.slice(0, -1).join(', ')} and ${heard.at(-1)}`}`;
}

/** How much of a plugin was listened to, and on which day: "6 settings · 31 Dec 2026". */
export function listenedLine(learned: { settings: number; at: string }): string {
  const day = new Date(learned.at);
  const when = Number.isNaN(day.getTime()) ? '' : ` \u00b7 ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
  return `${count(learned.settings, 'setting')}${when}`;
}

/** Where listening to a plugin stands: "Drive · 2 of 6". */
export function listeningLine(listening: { state: 'waiting' | 'listening' | 'failed' | 'stopped'; done: number; of: number; setting: string; problem: string | null }): string {
  if (listening.state === 'waiting') return 'Waiting its turn';
  if (listening.state === 'stopped') return 'Stopped before it was through';
  if (listening.state === 'failed') return listening.problem ?? 'It did not go through.';
  return listening.setting ? `${listening.setting} \u00b7 ${Math.min(listening.done + 1, listening.of)} of ${listening.of}` : 'Getting ready';
}

/** A sample rate in words: 44100 is "44.1 kHz". */
export function rateWords(hz: number): string {
  return `${Number((hz / 1000).toFixed(2))} kHz`;
}

/** How long a buffer is at a rate: 256 samples at 48 kHz are "5.3 ms". */
export function bufferTime(samples: number, hz: number): string {
  return `${((samples / hz) * 1000).toFixed(1)} ms`;
}
