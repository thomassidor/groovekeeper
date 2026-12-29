// Turns a summary into the text report: tracks, clips, tempo and what can't be carried over.
// Every name from the Set goes through `printable` or `quoted` on its way out.
import { basename } from 'node:path';
import type { DeviceKind, TrackKind } from './known.ts';
import type { Device, LiveSetSummary, Sample, SampleStatus, Track } from './summary.ts';
import { printable, quoted } from './text.ts';

const KIND: Record<TrackKind, string> = { audio: 'audio', midi: 'MIDI', group: 'group', return: 'return', main: 'main' };
/** How many file names a list in the report shows before it says "and N more". */
const MOST_NAMES = 20;

const round = (value: number, places = 2): string => String(Math.round(value * 10 ** places) / 10 ** places);
const megabytes = (bytes: number): string => `${round(bytes / (1024 * 1024), 1)} MB`;
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** "Eq8 ×2, Compressor2": each name once, in the order first seen. */
function counted(names: string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(', ');
}

function table(rows: string[][], right: boolean[]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => Array.from(row[column] ?? '').length)));
  return rows.map((row) => `  ${row.map((cell, column) => {
    const space = ' '.repeat(widths[column]! - Array.from(cell).length);
    return right[column] ? space + cell : cell + space;
  }).join('  ').trimEnd()}`);
}

function versionLine(summary: LiveSetSummary): string {
  const { creator, majorVersion, minorVersion } = summary.version;
  const details = [majorVersion === null ? null : `MajorVersion ${printable(majorVersion, 40)}`, minorVersion === null ? null : `MinorVersion ${printable(minorVersion, 40)}`].filter(Boolean).join(', ');
  return `Written by: ${creator === null ? 'not stated' : printable(creator)}${details ? ` (${details})` : ''}`;
}

function tempoLine(summary: LiveSetSummary): string {
  const { bpm, changes } = summary.tempo;
  if (bpm === null) return 'Tempo: unknown';
  if (!changes) return `Tempo: ${round(bpm)} BPM, no tempo changes`;
  return `Tempo: ${round(bpm)} BPM, with tempo changes: ${plural(changes.points, 'point')} between ${round(changes.lowest)} and ${round(changes.highest)} BPM`;
}

function locatorLine(summary: LiveSetSummary): string {
  const { locators } = summary;
  if (!locators.length) return 'Locators: none';
  const sorted = [...locators].sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  return `Locators: ${locators.length} (${sorted.map((locator) => `${quoted(locator.name, 40)} at beat ${locator.time === null ? '?' : round(locator.time)}`).join(', ')})`;
}

function trackRows(tracks: Track[]): string[][] {
  const rows = [['#', 'kind', 'colour', 'arr', 'ses', 'lanes', 'name']];
  tracks.forEach((track, index) => {
    const holdsClips = track.kind === 'audio' || track.kind === 'midi';
    const notes = [track.groupId === null ? '' : `in group ${track.groupName === null ? `${track.groupId}, which was not found` : quoted(track.groupName)}`, track.frozen ? 'frozen' : ''].filter(Boolean);
    rows.push([
      String(index + 1), KIND[track.kind], track.colorIndex === null ? '?' : String(track.colorIndex),
      holdsClips ? String(track.arrangementClips.length) : '-',
      holdsClips ? String(track.sessionClips.length) : '-',
      holdsClips ? String(track.takeLanes.length) : '-',
      quoted(track.name) + (notes.length ? ` (${notes.join(', ')})` : ''),
    ]);
  });
  return rows;
}

function sampleLines(samples: Sample[], status: SampleStatus, heading: string): string[] {
  const chosen = samples.filter((sample) => sample.status === status);
  if (!chosen.length) return [];
  const lines = [`  ${heading}`];
  for (const sample of chosen.slice(0, MOST_NAMES)) lines.push(`    ${quoted(sample.name)} (${plural(sample.clips, 'clip')})`);
  if (chosen.length > MOST_NAMES) lines.push(`    and ${chosen.length - MOST_NAMES} more`);
  return lines;
}

function deviceLines(devices: Device[]): string[] {
  const of = (kind: DeviceKind): Device[] => devices.filter((device) => device.kind === kind);
  const lines: string[] = [];
  const add = (label: string, names: string[]): void => {
    if (names.length) lines.push(`       ${label}: ${counted(names)}`);
  };
  add('Ableton devices', of('ableton').map((device) => printable(device.element)));
  add('Racks', of('rack').map((device) => printable(device.element)));
  add('Max for Live devices', of('max-for-live').map((device) => printable(device.element)));
  add('Third-party plugins (name listed, plugin not loaded)', of('plugin').map((device) => `${device.plugin?.format === 'unknown' ? 'unknown format' : device.plugin?.format} ${device.plugin?.name == null ? '(no name found)' : quoted(device.plugin.name)}`));
  return lines;
}

function leftOutLines(tracks: Track[]): string[] {
  const lines: string[] = [];
  tracks.forEach((track, index) => {
    if (track.kind !== 'midi' && !track.devices.length) return;
    lines.push(`  ${String(index + 1).padStart(3)}  ${quoted(track.name)} (${KIND[track.kind]} track)${track.kind === 'midi' ? ': the track itself' : ''}`);
    lines.push(...deviceLines(track.devices));
  });
  return lines.length ? lines : ['  nothing'];
}

/** The report as text, ending with a line break. Safe to print: it holds no control characters from the Set. */
export function formatReport(summary: LiveSetSummary): string {
  const { totals, tracks, samples } = summary;
  const clips = totals.audioClips;
  const audioClips = clips.arrangement + clips.session + clips.takeLanes;
  const signature = summary.timeSignature;
  const lines = [
    `Live Set: ${printable(basename(summary.file), 200)}`,
    `Project folder: ${printable(summary.projectFolder, 400)}`,
    versionLine(summary),
    `Unpacked size: ${megabytes(summary.unpackedBytes)}`,
    '',
  ];
  if (summary.warnings.length) lines.push('Warnings', ...summary.warnings.map((warning) => `  ${printable(warning, 400)}`), '');
  lines.push(
    tempoLine(summary),
    signature ? `Time signature: ${signature.numerator}/${signature.denominator}${signature.changes ? ', with changes' : ', no changes'}` : 'Time signature: unknown',
    locatorLine(summary),
    '',
    `Tracks: ${tracks.length} (${totals.tracks.audio} audio, ${totals.tracks.midi} MIDI, ${totals.tracks.group} group, ${totals.tracks.return} return, ${totals.tracks.main} main)`,
    '  arr: clips in the Arrangement. ses: clips in Session View. lanes: take lanes.',
    ...table(trackRows(tracks), [true, false, true, true, true, true, false]),
    '',
    `Audio clips: ${audioClips} (${clips.arrangement} in the Arrangement, ${clips.session} in Session View, ${clips.takeLanes} in take lanes). Warped: ${clips.warped}.`,
    `MIDI clips: ${totals.midiClips}. They are counted, not read.`,
    `Sample files the audio clips use: ${samples.length}. Found: ${totals.samples.found}. Missing: ${totals.samples.missing}. Outside the project, not checked: ${totals.samples.outside}.${totals.samples['no-path'] ? ` With no usable path: ${totals.samples['no-path']}.` : ''}`,
    ...sampleLines(samples, 'missing', 'Missing:'),
    ...sampleLines(samples, 'outside', 'Outside the project, not checked:'),
    ...sampleLines(samples, 'no-path', 'With no usable path:'),
    '',
    'Can\'t be carried over, by track',
    '  MIDI tracks and instruments: make the track audio first. Freeze and Flatten it in Live, or export it.',
    '  Ableton\'s own devices, racks and Max for Live devices only run inside Live. They are listed by the name the file gives them.',
    '  Devices inside a rack are listed with the track\'s other devices.',
    ...leftOutLines(tracks),
    '',
    'Skipped, because the reader does not know them',
    ...(summary.skipped.length ? summary.skipped.map((skipped) => `  ${printable(skipped.path, 120)} ×${skipped.count}`) : ['  nothing']),
  );
  return `${lines.join('\n')}\n`;
}
