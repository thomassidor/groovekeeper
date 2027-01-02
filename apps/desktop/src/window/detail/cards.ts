// What the detail panel says of a picked track, worked out from the project: a card for each of its effects with
// the values as text, the track's levels, and the line that says what kind of track it is. Read-only: the AI sets
// the values, the user reads them (docs/design.md).
import { EFFECTS, type AutomationLane, type Commands, type EffectInfo, type ParameterInfo, type ParameterValue, type ParameterValues, type Plugin, type Project, type Track } from '../../../../../packages/protocol/src/generated.ts';
import { eqHz } from '../../../../../packages/design/src/graph-places.ts';
import { count, frequency, level, number, pan, plain } from '../words.ts';
import { eqBands, eqResponse } from './eq.ts';

export interface Row {
  name: string;
  value: string;
}

export interface DeviceCard {
  pluginId: string;
  /** Its place in the chain, from 1. */
  n: number;
  title: string;
  /** For a third-party plugin: "VST3 · " and who made it. */
  maker: string | null;
  thirdParty: boolean;
  /**
   * bypassed: switched off, its settings kept. missing: a third-party plugin that is not on this computer.
   * crashed: one that stopped the engine and was switched off for it.
   */
  state: 'bypassed' | 'missing' | 'crashed' | null;
  /** The values of a bundled effect. A third-party plugin's are asked of the engine (outsideRows). */
  rows: Row[];
  /** For the EQ: its curve in dB at each of eqHz, and the curve in words. */
  eq: { curve: number[]; label: string } | null;
}

const automated = ' \u00b7 automated';
// A number without a unit, to two decimals at most: "1.4", "0.71"
const short = (value: number): string => String(Number(value.toFixed(2))).replace('-', '\u2212');
const tableOf = new Map<string, EffectInfo>(EFFECTS.map((effect) => [effect.type, effect]));

/** A bundled effect's values, all of them: what the project leaves out stands at its default. */
export function valuesOf(plugin: Plugin): ParameterValues {
  const all: ParameterValues = {};
  for (const parameter of tableOf.get(plugin.type)?.parameters ?? []) all[parameter.id] = parameter.default;
  return { ...all, ...plugin.parameters };
}

/** A value as the window writes it, with its unit. */
export function valueText(parameter: ParameterInfo, value: ParameterValue, project: Project): string {
  if (parameter.kind === 'toggle') return value === true ? 'on' : 'off';
  if (parameter.kind === 'track') return project.tracks.find((track) => track.id === value)?.name ?? 'none';
  if (parameter.kind === 'choice') return String(value);
  const n = Number(value);
  switch (parameter.unit) {
    case 'dB':
      return level(n);
    case 'Hz':
      return frequency(n);
    case 's':
      return `${number(n)} s`;
    case undefined:
      // A ratio is written as one: "2 : 1"
      return parameter.id === 'ratio' ? `${plain(n)} : 1` : short(n);
    default:
      return `${plain(n)} ${parameter.unit}`;
  }
}

const lanesOf = (track: Track, pluginId: string): AutomationLane[] => track.automation.filter((lane) => lane.target.kind === 'parameter' && lane.target.pluginId === pluginId && lane.points.length > 0);

/**
 * From the lowest to the highest value of a lane: "−14.0 to −3.0 dB", or the one value it stays at. A value that
 * is written as from one to another is one that moves: that is how a row says "automated".
 */
function rangeText(lane: AutomationLane, write: (value: number) => string): string {
  const values = lane.points.map((point) => point.value);
  const [low, high] = [write(Math.min(...values)), write(Math.max(...values))];
  if (low === high) return low;
  // The unit is said once, where both have the same
  // (Only a unit: what follows the last space of "2 : 1" is part of the value)
  const space = low.lastIndexOf(' ');
  const unit = space > 0 && !/\d/.test(low.slice(space)) ? low.slice(space) : '';
  return `${unit && high.endsWith(unit) ? low.slice(0, -unit.length) : low} to ${high}`;
}

// What of an effect is not said, by the values it has: a delay that follows the tempo has a note and no time of
// its own, and the other way round. The switch between them is said by which of the two is there.
const leftOut: Record<string, (values: ParameterValues) => string[]> = {
  delay: (values) => ['sync', values.sync === true ? 'timeMs' : 'note'],
  // The glitch does one of three things, and only that one's values are said
  glitch: (values) => (values.mode === 'tapeStop' ? ['slice', 'bits', 'holdHz'] : values.mode === 'crush' ? ['slice', 'stopBeats'] : ['stopBeats', 'bits', 'holdHz']),
};

// The rows of a bundled effect that is not the EQ: a row for each value. Values behind a switch of their own
// ("monoBelow.on" and "monoBelow.frequencyHz") are one row, which says "off" or the values.
function rowsOf(effect: EffectInfo, plugin: Plugin, track: Track, project: Project): Row[] {
  const values = valuesOf(plugin);
  const lanes = lanesOf(track, plugin.id);
  const skip = new Set(leftOut[effect.type]?.(values) ?? []);
  const rows: Row[] = [];
  const text = (parameter: ParameterInfo): string => {
    const lane = lanes.find((one) => one.target.kind === 'parameter' && one.target.parameterId === parameter.id);
    return lane ? rangeText(lane, (value) => valueText(parameter, value, project)) : valueText(parameter, values[parameter.id]!, project);
  };

  for (const parameter of effect.parameters) {
    if (skip.has(parameter.id)) continue;
    const group = parameter.id.includes('.') ? parameter.id.slice(0, parameter.id.indexOf('.')) : null;
    const behind = group ? effect.parameters.filter((other) => other.id.startsWith(`${group}.`) && other.id !== `${group}.on`) : [];
    if (group && effect.parameters.some((other) => other.id === `${group}.on`)) {
      if (parameter.id !== `${group}.on`) continue;
      rows.push({ name: parameter.name.replace(/ on$/, ''), value: values[parameter.id] === true ? behind.map(text).join(', ') : 'off' });
      continue;
    }
    rows.push({ name: parameter.name, value: text(parameter) });
  }
  return rows;
}

// The EQ in rows: only what does something. A band that is off, or on without gain, changes nothing and is not
// said. The curve says the rest.
function eqRows(plugin: Plugin, track: Track): Row[] {
  const values = valuesOf(plugin);
  const lanes = lanesOf(track, plugin.id);
  const moved = (group: string): string => (lanes.some((lane) => lane.target.kind === 'parameter' && lane.target.parameterId.startsWith(`${group}.`)) ? automated : '');
  const rows: Row[] = [];
  const pass = (group: 'highPass' | 'lowPass', name: string): void => {
    if (values[`${group}.on`] !== true) return;
    rows.push({ name: name + moved(group), value: `${frequency(Number(values[`${group}.frequencyHz`]))}, ${values[`${group}.slopeDbPerOctave`]} dB/oct` });
  };

  pass('highPass', 'High-pass');
  for (let i = 1; i <= eqBands; i++) {
    const gainDb = Number(values[`band${i}.gainDb`]);
    const isMoved = moved(`band${i}`);
    if (values[`band${i}.on`] !== true || (gainDb === 0 && !isMoved)) continue;
    const at = frequency(Number(values[`band${i}.frequencyHz`]));
    const shape = values[`band${i}.shape`];
    // A gain that a lane moves is neither a cut nor a boost for good
    const gainLane = lanes.find((lane) => lane.target.kind === 'parameter' && lane.target.parameterId === `band${i}.gainDb`);
    const name = shape === 'lowShelf' ? `Low shelf at ${at}` : shape === 'highShelf' ? `High shelf at ${at}` : `${gainLane ? 'Bell' : gainDb < 0 ? 'Cut' : 'Boost'} at ${at}`;
    rows.push({ name: name + isMoved, value: `${gainLane ? rangeText(gainLane, level) : level(gainDb)}, Q ${short(Number(values[`band${i}.q`]))}` });
  }
  pass('lowPass', 'Low-pass');
  const output = Number(values.outputGainDb);
  const outputLane = lanes.find((lane) => lane.target.kind === 'parameter' && lane.target.parameterId === 'outputGainDb');
  if (output !== 0 || outputLane) rows.push({ name: 'Output gain', value: outputLane ? rangeText(outputLane, level) : level(output) });
  return rows;
}

/**
 * A card for each effect on a track, in the order the sound passes through them.
 * `fell`: the ids of the plugins that stopped the engine. `installed`: the ids of the third-party plugins found on
 * this computer, or null while that is not known (nothing is called missing then).
 */
export function deviceCards(track: Track, project: Project, about: { fell: readonly string[]; installed: ReadonlySet<string> | null }): DeviceCard[] {
  return track.plugins.map((plugin, i) => {
    const effect = tableOf.get(plugin.type);
    const thirdParty = plugin.type === 'vst3' && !!plugin.plugin;
    const card: DeviceCard = {
      pluginId: plugin.id,
      n: i + 1,
      title: plugin.plugin?.name ?? effect?.name ?? plugin.type,
      maker: thirdParty ? `VST3 \u00b7 ${plugin.plugin!.maker}` : null,
      thirdParty,
      state: null,
      rows: [],
      eq: null,
    };

    // A plugin that stopped the engine stays switched off until the user switches it on: once it is on again, it
    // is a plugin like any other
    if (thirdParty && plugin.bypass && about.fell.includes(plugin.id)) card.state = 'crashed';
    else if (thirdParty && about.installed && !about.installed.has(plugin.plugin!.id)) card.state = 'missing';
    else if (plugin.bypass) card.state = 'bypassed';
    if (card.state || !effect) return card;

    if (effect.type === 'eq') {
      const response = eqResponse(valuesOf(plugin), project.sampleRate);
      card.rows = eqRows(plugin, track);
      card.eq = {
        curve: eqHz.map(response),
        label: card.rows.length ? `EQ curve: ${card.rows.map((row) => `${row.name[0]!.toLowerCase()}${row.name.slice(1).replace(automated, '')}, ${row.value}`).join('; ')}.` : 'EQ curve: flat, nothing is switched on.',
      };
    } else {
      card.rows = rowsOf(effect, plugin, track, project);
    }
    return card;
  });
}

/** What a third-party plugin shows for its parameters that matter, as the engine answers plugin.getParameters. */
export function outsideRows(answer: Commands['plugin.getParameters']['result']): Row[] {
  return (answer.profile ?? []).flatMap((parameter) => {
    const shown = answer.shown?.[parameter.id];
    if (shown === undefined) return [];
    // Many plugins write the unit into what they show; where one does not, it is added
    const unit = parameter.unit && !shown.toLowerCase().includes(parameter.unit.toLowerCase()) ? ` ${parameter.unit}` : '';
    return [{ name: parameter.name, value: `${shown.replace(/^-(?=\d)/, '\u2212')}${unit}` }];
  });
}

/** The track's own levels: volume, pan and what it sends. What a lane moves is written as from where to where. */
export function levelRows(track: Track, project: Project): Row[] {
  const lane = (wanted: (target: AutomationLane['target']) => boolean): AutomationLane | undefined => track.automation.find((one) => one.points.length > 0 && wanted(one.target));
  const volume = lane((target) => target.kind === 'volume');
  const panned = lane((target) => target.kind === 'pan');
  const rows: Row[] = [
    { name: 'Volume', value: volume ? rangeText(volume, level) : level(track.volumeDb) },
    { name: 'Pan', value: panned ? rangeText(panned, pan) : pan(track.pan) },
  ];
  for (const send of track.sends) {
    const moved = lane((target) => target.kind === 'send' && target.toTrackId === send.toTrackId);
    const to = project.tracks.find((other) => other.id === send.toTrackId)?.name ?? 'a removed track';
    rows.push({ name: `To ${to}`, value: moved ? rangeText(moved, level) : level(send.levelDb) });
  }
  // Muted in the mix, which is another thing than the M beside its name: that one is for listening only
  if (track.mute) rows.push({ name: 'Mix mute', value: 'on' });
  return rows;
}

/** What kind of track it is and what belongs to it: "bus · Guitar L, Guitar R". */
export function kindOf(track: Track, project: Project): string {
  const names = (tracks: Track[]): string => tracks.map((one) => one.name).join(', ');
  if (track.kind === 'master') return 'master';
  if (track.kind === 'audio') {
    const into = project.tracks.find((other) => other.id === track.outputTrackId);
    return `audio \u00b7 ${count(track.clips.length, 'clip')}${into ? ` \u00b7 into ${into.name}` : ''}`;
  }
  const sources = track.kind === 'bus' ? project.tracks.filter((other) => other.outputTrackId === track.id) : project.tracks.filter((other) => other.sends.some((send) => send.toTrackId === track.id));
  if (sources.length === 0) return `${track.kind} \u00b7 nothing plays into it`;
  return `${track.kind} \u00b7 ${track.kind === 'return' ? 'from ' : ''}${names(sources)}`;
}
