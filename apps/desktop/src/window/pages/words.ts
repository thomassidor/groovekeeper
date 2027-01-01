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
  devices: ['Devices', 'tracks with Live devices'], automation: ['Automation', 'tracks with automation'], sets: ['Sets', 'sets'], more: ['More', 'more'],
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
  return { kept, changed: capped(report.changed.map(single), 'changes'), out: capped(report.leftOut.map(single), 'left out') };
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

/** What is said of the API key: whether one is saved, never the key. */
export function keyLine(runsOn: { hasKey: boolean; canKeep: boolean }): string {
  if (!runsOn.canKeep) return 'This computer has no keychain the app can use, so a key cannot be saved here.';
  return runsOn.hasKey ? 'A key is saved, encrypted by this computer\u2019s keychain.' : 'No key is saved.';
}

/** What is said beside the switch that lets an AI from outside in. */
export function outsideLine(outside: { on: boolean; address: string | null; file: string | null; stage: string | null }): string {
  if (!outside.on) return 'Off. Nothing can connect.';
  const work = outside.stage ? ` At work now: ${outside.stage}.` : '';
  return `On, at ${outside.address}. The address and its token are in ${outside.file}.${work}`;
}

/** What is said beside the button that scans for plugins. `places`: how many are searched; null for the system's own. */
export function scanLine(scan: { state: 'idle' | 'running' | 'done' | 'stopped' | 'failed'; looked: number; found: number; blocked: number; skipped: number; message: string | null }, places: number | null): string {
  const where = places === null ? 'The system\u2019s VST3 folders are searched.' : `${count(places, 'place is', 'places are')} searched, as GK_PLUGIN_FOLDERS says.`;
  const counted = [`looked at ${count(scan.looked, 'file')}`, `found ${count(scan.found, 'plugin')}`, ...(scan.blocked ? [`${scan.blocked} blocked`] : []), ...(scan.skipped ? [`${scan.skipped} skipped, blocked before`] : [])].join(' \u00b7 ');
  const said = scan.message ? ` ${scan.message}` : '';
  const first = counted.charAt(0).toUpperCase() + counted.slice(1);
  if (scan.state === 'running') return `Scanning: ${counted} so far.`;
  if (scan.state === 'done') return `${first}.${said}`;
  if (scan.state === 'stopped') return `Stopped. ${first}. What was found is saved.`;
  if (scan.state === 'failed') return `The scan could not finish.${said}`;
  return `${where} Each plugin is tested separately first.`;
}

/** How many settings a plugin has, and how many of them the AI is shown. */
export function settingsOf(plugin: { settings: number; shown: number | null }): string {
  return plugin.shown === null ? count(plugin.settings, 'setting') : `${plugin.shown} of ${count(plugin.settings, 'setting')}`;
}

/** What listening to a plugin found, in a few words: "Changes level and tone". */
export function heardLine(heard: readonly string[]): string {
  if (!heard.length) return 'No single setting changed the sound';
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
  if (listening.state === 'stopped') return 'Stopped before it finished';
  if (listening.state === 'failed') return listening.problem ?? 'It could not be listened to.';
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

const soundNames: Record<string, [string, string]> = { riser: ['riser', 'risers'], downer: ['downer', 'downers'], impact: ['impact', 'impacts'], sweep: ['sweep', 'sweeps'], other: ['other', 'others'] };

/** What a scan of the sample folder found: "412 sounds: 38 risers, 12 downers, 51 impacts, 9 sweeps, 302 others." */
export function soundsLine(sounds: { folder: string | null; scanning: { done: number; of: number } | null; counts: Record<string, number>; unread: number; more: boolean }): string {
  if (!sounds.folder) return 'No folder chosen.';
  if (sounds.scanning) return sounds.scanning.of ? `Measuring ${Math.min(sounds.scanning.done + 1, sounds.scanning.of)} of ${sounds.scanning.of}. No sound is played.` : 'Looking for sounds.';
  const all = Object.values(sounds.counts).reduce((sum, count) => sum + count, 0);
  if (!all) return sounds.unread ? `No sound in it could be read (${sounds.unread} tried).` : 'No sounds found in it.';
  const kinds = Object.entries(soundNames).filter(([kind]) => sounds.counts[kind]).map(([kind, [one, many]]) => `${sounds.counts[kind]} ${sounds.counts[kind] === 1 ? one : many}`);
  const more = [sounds.unread ? `${sounds.unread} could not be read.` : '', sounds.more ? 'The folder holds more: the first 5000 by name were taken.' : ''].filter(Boolean);
  return [`${all} ${all === 1 ? 'sound' : 'sounds'}: ${kinds.join(', ')}.`, ...more].join(' ');
}

/** How long a sound is: "0.4 s", "12 s". */
export function soundLength(seconds: number): string {
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
}
