// What the tools answer, as short plain text: the project, and what was measured. A model reads this, so it is
// compact, keeps to real units, and names every track and device by its id.
import { clipSpan, Tempo } from '../../protocol/src/time.ts';
import { EFFECTS, type Analysis, type AutomationLane, type Comparison, type Masking, type Project, type Track } from '../../protocol/src/generated.ts';

const one = (value: number): string => (Math.round(value * 10) / 10).toFixed(1);
const two = (value: number): string => (Math.round(value * 100) / 100).toFixed(2);
const maybe = (value: number | null, unit: string): string => (value === null ? 'none' : `${one(value)} ${unit}`);

/** 75.5 seconds as "1:15.5". */
export function clock(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, '0')}.${tenths % 10}`;
}

const hz = (value: number): string => (value >= 1000 ? `${value / 1000} kHz` : `${value} Hz`);

export function beatsPerBar(project: Project): number {
  return (project.timeSignature.numerator * 4) / project.timeSignature.denominator;
}

/** Beats as "bar 9" or "bar 9, beat 2.5". */
export function barOf(project: Project, beats: number): string {
  const per = beatsPerBar(project);
  const bar = Math.floor(beats / per + 1e-9) + 1;
  const beat = beats - (bar - 1) * per + 1;
  return Math.abs(beat - 1) < 1e-6 ? `bar ${bar}` : `bar ${bar}, beat ${two(beat)}`;
}

/** Seconds at a beat, through the tempo map. */
export function secondsAt(project: Project, beats: number): number {
  let seconds = 0;
  for (let i = 0; i < project.tempoMap.length; i++) {
    const point = project.tempoMap[i]!;
    const next = project.tempoMap[i + 1];
    const until = next && next.beat < beats ? next.beat : beats;
    if (until > point.beat) seconds += ((until - point.beat) * 60) / point.bpm;
    if (!next || next.beat >= beats) break;
  }
  return seconds;
}

function laneText(lane: AutomationLane, project: Project): string {
  const target =
    lane.target.kind === 'volume' || lane.target.kind === 'pan'
      ? lane.target.kind
      : lane.target.kind === 'send'
        ? `send to ${lane.target.toTrackId}`
        : `${lane.target.pluginId} ${lane.target.parameterId}`;
  const values = lane.points.map((point) => point.value);
  return `${target}: ${lane.points.length} points from ${barOf(project, lane.points[0]!.beat)} to ${barOf(project, lane.points.at(-1)!.beat)}, ${one(Math.min(...values))} to ${one(Math.max(...values))}`;
}

function trackLine(track: Track, project: Project): string {
  const name = (id: string | null): string => project.tracks.find((other) => other.id === id)?.name ?? 'the master';
  const parts = [`${track.id} · ${track.kind} · "${track.name}"`, `${one(track.volumeDb)} dB`, track.pan === 0 ? 'centre' : `pan ${two(track.pan)}`];
  if (track.kind !== 'master' && track.outputTrackId) parts.push(`into "${name(track.outputTrackId)}"`);
  if (track.sends.length) parts.push(`sends: ${track.sends.map((send) => `"${name(send.toTrackId)}" ${one(send.levelDb)} dB`).join(', ')}`);
  if (track.plugins.length) parts.push(`devices: ${track.plugins.map((plugin) => `${plugin.type}${plugin.bypass ? ' (bypassed)' : ''}`).join(', ')}`);
  if (track.clips.length) parts.push(`${track.clips.length} clip${track.clips.length === 1 ? '' : 's'}`);
  if (track.automation.length) parts.push(`${track.automation.length} automation lane${track.automation.length === 1 ? '' : 's'}`);
  if (track.mute) parts.push('muted');
  if (track.solo) parts.push('solo');
  if (track.locked) parts.push('LEFT AS IS: you can read it and not change it');
  return parts.join(' · ');
}

/** How long the song is: to the end of its last clip. */
export function songSeconds(project: Project): number {
  const tempo = new Tempo(project.tempoMap);
  let end = 0;
  // Where a clip ends follows from its stretch too: one with warp markers ends on a beat, whatever the tempo is
  for (const track of project.tracks) for (const clip of track.clips) end = Math.max(end, tempo.secondsAt(clipSpan(clip, tempo).toBeat));
  return end;
}

/** The project in a screenful: what it is, its sections, and each track in a line. */
export function projectText(project: Project): string {
  const tempo = project.tempoMap.length === 1 ? `${project.tempoMap[0]!.bpm} bpm` : `${project.tempoMap[0]!.bpm} bpm at the start, ${project.tempoMap.length - 1} tempo changes`;
  const lines = [
    `"${project.name}": ${tempo}, ${project.timeSignature.numerator}/${project.timeSignature.denominator}, ${project.key ? `${project.key.tonic} ${project.key.mode}` : 'key not set'}, ${clock(songSeconds(project))} long, revision ${project.revision}.`,
    `Brief: ${project.brief ? JSON.stringify(project.brief) : 'none given'}`,
  ];
  if (project.sections.length) {
    lines.push(`Sections: ${project.sections.map((section) => `"${section.name}" bars ${section.startBar} to ${section.startBar + section.lengthBars - 1} (${section.id})`).join('; ')}`);
  } else {
    lines.push('Sections: none');
  }
  lines.push('Tracks, in order:');
  for (const track of project.tracks) lines.push(trackLine(track, project));
  if (project.checkpoints.length) lines.push(`Checkpoints: ${project.checkpoints.map((checkpoint) => `"${checkpoint.name}" (${checkpoint.id})`).join('; ')}`);
  return lines.join('\n');
}

/** One track with everything on it: each device with what is set on it, each lane, each clip. */
export function trackText(project: Project, trackId: string): string | null {
  const track = project.tracks.find((other) => other.id === trackId);
  if (!track) return null;
  const lines = [trackLine(track, project)];
  track.plugins.forEach((plugin, index) => {
    const info = EFFECTS.find((effect) => effect.type === plugin.type);
    if (!info) {
      lines.push(`Device ${index + 1}: ${plugin.id} · ${plugin.type}${plugin.plugin ? ` "${plugin.plugin.name}"` : ''}${plugin.bypass ? ' · bypassed' : ''} · its settings are its own`);
      return;
    }
    // What differs from the effect as it comes: the rest is at its defaults
    const set = info.parameters.filter((parameter) => JSON.stringify(plugin.parameters[parameter.id]) !== JSON.stringify(parameter.default));
    const values = set.map((parameter) => `${parameter.id}=${JSON.stringify(plugin.parameters[parameter.id])}`);
    lines.push(`Device ${index + 1}: ${plugin.id} · ${plugin.type}${plugin.bypass ? ' · bypassed' : ''} · ${values.length ? values.join(', ') : 'everything at its default'}`);
  });
  for (const lane of track.automation) lines.push(`Automation, ${laneText(lane, project)}`);
  const shown = track.clips.slice(0, 40);
  for (const clip of shown) {
    const asset = project.assets.find((other) => other.id === clip.assetId);
    const bits = [`${clip.id}`, `"${asset?.name ?? clip.assetId}"`, `at ${barOf(project, clip.startBeats)} (${clock(secondsAt(project, clip.startBeats))})`, `${one(clip.lengthSeconds)} s of the file from ${one(clip.offsetSeconds)} s`];
    if (clip.gainDb !== 0) bits.push(`gain ${one(clip.gainDb)} dB`);
    if (clip.fadeInSeconds || clip.fadeOutSeconds) bits.push(`fades ${two(clip.fadeInSeconds)} s in, ${two(clip.fadeOutSeconds)} s out`);
    if (clip.stretch) bits.push(clip.stretch.timeRatio ? `stretched to ${two(clip.stretch.timeRatio)} of its length` : 'follows the tempo by markers');
    lines.push(`Clip: ${bits.join(' · ')}`);
  }
  if (track.clips.length > shown.length) lines.push(`… and ${track.clips.length - shown.length} more clips.`);
  return lines.join('\n');
}

/** The bands with the most in them, loudest first: "250 Hz −21.3". */
function fullest(spectrum: number[], bandsHz: number[], count: number): string {
  return spectrum
    .map((db, band) => ({ db, band }))
    .filter((entry) => entry.db > -100)
    .sort((a, b) => b.db - a.db)
    .slice(0, count)
    .map((entry) => `${hz(bandsHz[entry.band]!)} ${one(entry.db)}`)
    .join(', ');
}

export type MeasureDetail = 'summary' | 'spectrum' | 'stereo' | 'sections';

/** What was measured on one sound. `detail` adds every band, the stereo numbers of every band, or each section's spectrum. */
export function analysisText(analysis: Analysis, what: string, detail: MeasureDetail = 'summary'): string {
  const lines = [`${what}, ${clock(analysis.seconds)} long${analysis.fromSeconds ? `, from ${clock(analysis.fromSeconds)}` : ''}.`];
  const { loudness, peaks, dynamics, stereo } = analysis;
  if (loudness.integratedLufs === null) {
    lines.push('Too quiet to have a loudness: next to nothing sounds in it.');
  } else {
    lines.push(
      `Loudness: integrated ${one(loudness.integratedLufs)} LUFS, range ${maybe(loudness.rangeLu, 'LU')}, loudest 3 s ${maybe(loudness.shortTermMaxLufs, 'LUFS')}, loudest 0.4 s ${maybe(loudness.momentaryMaxLufs, 'LUFS')}.`,
    );
  }
  lines.push(`Peaks: true peak ${maybe(peaks.trueDb, 'dBTP')}, highest sample ${maybe(peaks.sampleDb, 'dBFS')}. Crest ${maybe(dynamics.crestDb, 'dB')}, true peak over loudness ${maybe(dynamics.peakToLoudnessDb, 'dB')}.`);
  if (detail === 'spectrum') {
    // Bands with next to nothing in them are left out: more than 70 dB under the fullest
    const top = Math.max(...analysis.spectrum);
    const bands = analysis.spectrum.map((db, band) => ({ db, band })).filter((entry) => entry.db > top - 70);
    lines.push(`Spectrum, dB in each third-octave band (bands left out are empty): ${bands.map((entry) => `${hz(analysis.bandsHz[entry.band]!)} ${one(entry.db)}`).join(' | ')}`);
  } else {
    lines.push(`Fullest bands (dB): ${fullest(analysis.spectrum, analysis.bandsHz, 6) || 'none'}.`);
  }
  if (analysis.channels === 2 && stereo.correlation !== null) {
    const worst = stereo.monoLossByBand.map((db, band) => ({ db, band })).sort((a, b) => a.db - b.db)[0]!;
    lines.push(
      `Stereo: correlation ${two(stereo.correlation)}, left over right ${maybe(stereo.balanceDb, 'dB')}, ${maybe(stereo.monoLossDb, 'dB')} when summed to mono (most lost around ${hz(analysis.bandsHz[worst.band]!)}: ${one(worst.db)} dB).`,
    );
    if (detail === 'stereo') {
      lines.push(`Width of each band, 0 to 1: ${stereo.widthByBand.map((width, band) => `${hz(analysis.bandsHz[band]!)} ${two(width)}`).join(' | ')}`);
      lines.push(`Lost in mono in each band, dB: ${stereo.monoLossByBand.map((db, band) => `${hz(analysis.bandsHz[band]!)} ${one(db)}`).join(' | ')}`);
    }
  } else if (analysis.channels === 1) {
    lines.push('One channel: nothing to say of stereo.');
  }
  lines.push(`Noise floor: ${maybe(analysis.noiseFloorDb, 'dBFS')}.`);
  lines.push(analysis.problems.length ? `Problems: ${analysis.problems.map((problem) => problem.words).join(' ')}` : 'Problems: none found.');
  if (analysis.sections.length) {
    lines.push('Sections:');
    for (const section of analysis.sections) {
      const spectrum = detail === 'sections' ? ` Fullest bands: ${fullest(section.spectrum, analysis.bandsHz, 5)}.` : '';
      lines.push(`  "${section.name}" ${clock(section.fromSeconds)} to ${clock(section.toSeconds)}: ${maybe(section.integratedLufs, 'LUFS')}, loudest 3 s ${maybe(section.shortTermMaxLufs, 'LUFS')}.${spectrum}`);
    }
  }
  if (analysis.tempo) {
    const tempo = analysis.tempo;
    lines.push(
      tempo.bpm === null
        ? 'Tempo: none can be told from it.'
        : `Tempo: ${two(tempo.bpm)} bpm, first beat at ${two(tempo.firstBeatSeconds ?? 0)} s, confidence ${two(tempo.confidence)}${tempo.toConfirm ? '. UNSURE: the user has to confirm it before it is used' : ''}. ${tempo.onsets} starts of sounds found.`,
    );
  }
  if (analysis.key) {
    const key = analysis.key;
    lines.push(
      key.key === null
        ? 'Key: none can be told from it.'
        : `Key: ${key.key}, confidence ${two(key.confidence)}${key.second ? `, next best ${key.second}` : ''}${key.toConfirm ? '. UNSURE: the user has to confirm it before it is used' : ''}.`,
    );
  }
  return lines.join('\n');
}

/**
 * What was measured on one sound, in a line: for a list of every track or every recording, where the whole of
 * `analysisText` for each would be a page. Its sections follow where the song has them, and its tempo and key
 * where it is a file.
 */
export function analysisLine(analysis: Analysis, what: string): string {
  const { loudness, peaks, dynamics } = analysis;
  if (loudness.integratedLufs === null) return `${what}: too quiet to have a loudness, next to nothing sounds in it.`;
  const bits = [
    `${one(loudness.integratedLufs)} LUFS, loudest 3 s ${maybe(loudness.shortTermMaxLufs, 'LUFS')}, true peak ${maybe(peaks.trueDb, 'dBTP')}, crest ${maybe(dynamics.crestDb, 'dB')}, noise floor ${maybe(analysis.noiseFloorDb, 'dBFS')}`,
    `fullest ${fullest(analysis.spectrum, analysis.bandsHz, 3) || 'none'}`,
  ];
  if (analysis.channels === 2 && analysis.stereo.monoLossDb !== null) bits.push(`${one(analysis.stereo.monoLossDb)} dB in mono`);
  if (analysis.tempo) bits.push(analysis.tempo.bpm === null ? 'no tempo can be told' : `${two(analysis.tempo.bpm)} bpm (confidence ${two(analysis.tempo.confidence)}${analysis.tempo.toConfirm ? ', UNSURE' : ''})`);
  if (analysis.key) bits.push(analysis.key.key === null ? 'no key can be told' : `${analysis.key.key} (confidence ${two(analysis.key.confidence)}${analysis.key.toConfirm ? ', UNSURE' : ''})`);
  if (analysis.sections.length) bits.push(`by section in LUFS: ${analysis.sections.map((section) => `"${section.name}" ${section.integratedLufs === null ? 'silent' : one(section.integratedLufs)}`).join(', ')}`);
  return `${what}: ${bits.join('; ')}. ${analysis.problems.length ? analysis.problems.map((problem) => problem.words).join(' ') : 'No problems found.'}`;
}

/** Which tracks cover which. */
export function maskingText(masking: Masking, project: Project): string {
  const name = (id: string): string => `"${project.tracks.find((track) => track.id === id)?.name ?? id}" (${id})`;
  if (!masking.pairs.length) return 'None of these tracks covers another by enough to say (every score is under 0.05).';
  const lines = ['How much of a track is covered by another, from 0 (none) to 1 (all of it), where the covered track sounds:'];
  for (const pair of masking.pairs) {
    const bands = pair.worstBands.map((band) => `${hz(band.hz)} ${two(band.score)}`).join(', ');
    lines.push(`${name(pair.coveredTrackId)} by ${name(pair.byTrackId)}: ${two(pair.score)}. Most in: ${bands || 'no band'}. Worst from ${clock(pair.worst.fromSeconds)} to ${clock(pair.worst.toSeconds)}: ${two(pair.worst.score)}.`);
  }
  if (masking.leftOut) lines.push(`${masking.leftOut} more pairs with less covering are not listed.`);
  return lines.join('\n');
}

/** The variants no section chose and no clip plays: each as "part: variant". */
export function unusedVariants(project: Project): string[] {
  const chosen = new Set(project.sections.flatMap((section) => section.choices.map((choice) => choice.variantId)));
  const played = new Set(project.tracks.flatMap((track) => track.clips.map((clip) => `${track.partId ?? ''} ${clip.assetId}`)));
  return project.parts.flatMap((part) => part.variants.filter((variant) => !chosen.has(variant.id) && !played.has(`${part.id} ${variant.assetId}`)).map((variant) => `${part.name}: ${variant.name}`));
}

/** The parts with their variants: what there is to choose from, the track that plays each part, and what is used where. */
export function partsText(project: Project): string {
  if (!project.parts.length) return 'The project has no parts: every track simply holds its clips.';
  const lines: string[] = [];
  for (const part of project.parts) {
    const track = project.tracks.find((one) => one.partId === part.id);
    lines.push(`${part.id} · "${part.name}" · role ${part.role} · ${track ? `plays on track ${track.id}${track.locked ? ' (LEFT AS IS)' : ''}` : 'NO TRACK plays it'}`);
    for (const variant of part.variants) {
      const asset = project.assets.find((one) => one.id === variant.assetId);
      const inSections = project.sections.filter((section) => section.choices.some((choice) => choice.variantId === variant.id)).map((section) => `"${section.name}"`);
      const clips = track?.clips.filter((clip) => clip.assetId === variant.assetId).length ?? 0;
      const bits = [`  ${variant.id} · "${variant.name}" · file ${variant.assetId} · ${one(variant.lengthSeconds)} s${asset && variant.lengthSeconds < asset.lengthSeconds - 0.01 ? ` from ${one(variant.offsetSeconds)} s of its file` : ''}`];
      if (variant.variantSetId) bits.push(`linked set ${variant.variantSetId}`);
      if (variant.notes) bits.push(`notes: ${variant.notes}`);
      bits.push(inSections.length ? `chosen in ${inSections.join(', ')}` : 'chosen nowhere');
      bits.push(clips ? `${clips} clip${clips === 1 ? '' : 's'} on the track` : 'not on the timeline');
      lines.push(bits.join(' · '));
    }
  }
  lines.push('', project.sections.length ? 'Sections, with what is chosen in each:' : 'There are no sections yet.');
  for (const section of project.sections) {
    const chosen = section.choices.map((choice) => `${project.parts.find((part) => part.id === choice.partId)?.name ?? choice.partId}: ${project.parts.flatMap((part) => part.variants).find((variant) => variant.id === choice.variantId)?.name ?? choice.variantId}`);
    lines.push(`${section.id} · "${section.name}" · bars ${section.startBar} to ${section.startBar + section.lengthBars - 1} · ${chosen.join('; ') || 'nothing chosen'}`);
  }
  const unused = unusedVariants(project);
  lines.push('', unused.length ? `Used nowhere: ${unused.join('; ')}.` : 'Every variant is used somewhere.');
  return lines.join('\n');
}

/** Two states of the project against each other. */
export function comparisonText(comparison: Comparison): string {
  const side = (which: 'a' | 'b'): string => {
    const mix = comparison[which];
    return `${which}: integrated ${maybe(mix.loudness.integratedLufs, 'LUFS')}, range ${maybe(mix.loudness.rangeLu, 'LU')}, true peak ${maybe(mix.peaks.trueDb, 'dBTP')}, crest ${maybe(mix.dynamics.crestDb, 'dB')}, ${maybe(mix.monoLossDb, 'dB')} in mono.`;
  };
  const bands = comparison.difference.spectrum
    .map((db, band) => ({ db, band }))
    .filter((entry) => Math.abs(entry.db) >= 1)
    .map((entry) => `${hz(comparison.bandsHz[entry.band]!)} ${entry.db > 0 ? '+' : ''}${one(entry.db)}`);
  return [side('a'), side('b'), ...comparison.words, bands.length ? `Bands that differ by 1 dB or more, b against a: ${bands.join(' | ')}` : 'No band differs by 1 dB or more.', 'A louder version is not a better one: judge them at matched loudness.'].join(
    '\n',
  );
}
