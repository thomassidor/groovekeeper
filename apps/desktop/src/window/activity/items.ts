// The activity list in words: each step of the project's command log as one item that says what was changed, why,
// and what it was set to (SPEC section 9: "reason, commands and measured effect for each action, each with a jump
// link and undo"). Nothing here touches the page: what an item says can be tested without a window.
//
// What is measured (loudness, overlap) comes with the measurements. Until then the third line of an item says what
// the step set, and what the value was before where the log knows it.
import { EFFECTS, type AutomationTarget, type EffectInfo, type LogEntry, type ParameterInfo, type ParameterValue, type Plugin, type Project, type Track } from '../../../../../packages/protocol/src/generated.ts';
import { valueText } from '../detail/cards.ts';
import { count, level, pan, plain, tempo } from '../words.ts';

export interface Item {
  seq: number;
  /** The project's revision after the step. */
  revision: number;
  /** Who did it. */
  source: LogEntry['source'];
  /** When, as an ISO date. */
  at: string;
  /** In effect, or taken back. */
  state: 'kept' | 'reverted';
  /** Who and what: "Guitars · EQ", "You · Lead vocal · mute". */
  what: string;
  /** Why, in the words of who did it. */
  reason: string | null;
  /** What it set: "Volume −6.5 to −3.0 dB". */
  said: string | null;
  /** When, as hours and minutes of the day here. */
  time: string;
  /** The track to show for it, if it is still there. */
  trackId: string | null;
  /** "this": the latest step in effect, which an undo takes back. "to": an older one, taken back with all after it. */
  undo: 'this' | 'to' | null;
  /** "this": the step a redo brings forward. "to": one brought forward with those taken back before it. */
  redo: 'this' | 'to' | null;
}

const dot = ' \u00b7 ';
const effects = new Map<string, EffectInfo>(EFFECTS.map((effect) => [effect.type, effect]));

/** One command of a step: on its own, or inside a batch. */
interface Asked {
  command: string;
  params: Record<string, unknown>;
}

/** What one command comes to in words. */
interface Told {
  /** The track it is about, if it is about one. */
  track: Track | null;
  /** In place of a track's name: "Project", "Sections", or the name of a track that is no longer there. */
  where: string;
  /** What of it: "EQ", "volume", "new clip". */
  thing: string;
  /** What it set, each with where in the project the old value would be. */
  set: Array<{ field?: string; name: string; value: string; write?: (old: unknown) => string | null }>;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const real = (value: unknown): number | null => (typeof value === 'number' ? value : null);

function lookIn(project: Project) {
  const track = (id: unknown): Track | null => project.tracks.find((one) => one.id === id) ?? null;
  return {
    track,
    plugin(id: unknown): { track: Track; plugin: Plugin } | null {
      for (const one of project.tracks) {
        const plugin = one.plugins.find((it) => it.id === id);
        if (plugin) return { track: one, plugin };
      }
      return null;
    },
    clipOn(id: unknown): Track | null {
      return project.tracks.find((one) => one.clips.some((clip) => clip.id === id)) ?? null;
    },
  };
}

const nameOf = (plugin: Plugin): string => plugin.plugin?.name ?? effects.get(plugin.type)?.name ?? plugin.type;

function targetWords(target: AutomationTarget | undefined, project: Project): string {
  const found = lookIn(project);
  switch (target?.kind) {
    case 'volume':
      return 'volume';
    case 'pan':
      return 'pan';
    case 'send':
      return `send to ${found.track(target.toTrackId)?.name ?? 'a track'}`;
    case 'parameter': {
      const plugin = found.plugin(target.pluginId)?.plugin;
      const parameter = plugin && effects.get(plugin.type)?.parameters.find((one) => one.id === target.parameterId);
      return plugin ? `${nameOf(plugin)}${parameter ? `, ${parameter.name.toLowerCase()}` : ''}` : 'a device';
    }
    default:
      return 'a value';
  }
}

// A part of an effect that is on or off, such as "Band 4 on": said as "Band 4 switched on", not "Band 4 on on"
function switched(parameter: ParameterInfo, value: ParameterValue): Told['set'][number] | null {
  if (parameter.kind !== 'toggle') return null;
  const part = parameter.name.endsWith(' on') ? parameter.name.slice(0, -3) : parameter.name;
  return { name: `${part} switched ${value === true ? 'on' : 'off'}`, value: '' };
}

const seconds = (value: number): string => (value < 1 ? `${plain(Math.round(value * 1000))} ms` : `${plain(value)} s`);

/** One command in words, with the project as it is now to name things by. */
function tell({ command, params }: Asked, project: Project): Told {
  const found = lookIn(project);
  const gone = 'A track';
  const onTrack = (track: Track | null, thing: string, set: Told['set'] = []): Told => ({ track, where: track?.name ?? gone, thing, set });
  const ofProject = (thing: string, set: Told['set'] = []): Told => ({ track: null, where: 'Project', thing, set });
  const track = found.track(params.trackId);

  switch (command) {
    case 'project.setTempo': {
      const bpm = real(params.bpm);
      return ofProject(params.timeSignature && bpm === null && !params.tempoMap ? 'time signature' : 'tempo', bpm === null ? [] : [{ name: 'Tempo', value: tempo(bpm) }]);
    }
    case 'project.setKey': {
      const key = params.key as { tonic?: string; mode?: string } | null | undefined;
      return ofProject('key', key?.tonic ? [{ name: 'Key', value: `${key.tonic} ${key.mode}` }] : []);
    }
    case 'project.setBrief':
      return ofProject('brief');
    case 'project.setImportReport':
      return ofProject('import report');
    case 'history.restore': {
      const checkpoint = project.checkpoints.find((one) => one.id === params.checkpointId);
      return ofProject('back to a checkpoint', checkpoint ? [{ name: 'Back to', value: `\u201c${checkpoint.name}\u201d` }] : []);
    }
    case 'asset.make': {
      const recipe = (params.recipe ?? {}) as { kind?: unknown; seconds?: unknown };
      const kinds: Record<string, string> = { riser: 'Riser', downer: 'Downer', subDrop: 'Sub drop', impact: 'Impact' };
      const seconds = real(recipe.seconds);
      return ofProject('sound made', [{ name: 'Sound', value: kinds[text(recipe.kind) ?? ''] ?? 'Sound' }, ...(seconds === null ? [] : [{ name: 'Length', value: `${seconds.toFixed(1)} s` }])]);
    }
    case 'asset.import': {
      // Of where the file was on the disk, only its name is said
      const file = (text(params.path) ?? '').split(/[\\/]/).pop() ?? '';
      return ofProject('audio file', [{ name: 'File', value: text(params.name) ?? file }]);
    }
    case 'section.create': {
      const from = real(params.startBar) ?? 1;
      const bars = real(params.lengthBars) ?? 1;
      return { track: null, where: 'Sections', thing: text(params.name) ?? 'new', set: [{ name: 'Bars', value: `${from} to ${from + bars - 1}` }] };
    }
    case 'section.delete':
      return { track: null, where: 'Sections', thing: 'one removed', set: [] };
    case 'track.create': {
      // The track it made is the one of that name that is there now, if any
      const kind = text(params.kind) ?? 'track';
      const name = text(params.name) ?? gone;
      const made = found.track(params.id) ?? project.tracks.find((one) => one.name === name && one.kind === kind) ?? null;
      return { track: made, where: name, thing: `new ${kind === 'audio' ? 'track' : kind}`, set: [] };
    }
    case 'track.update': {
      const changed = ['name', 'colour', 'partId', 'index'].filter((key) => key in params).map((key) => ({ name: 'name', colour: 'colour', partId: 'part', index: 'place' })[key]!);
      return onTrack(track, changed.join(', ') || 'unchanged', text(params.name) ? [{ name: 'Name', value: text(params.name)! }] : []);
    }
    case 'track.delete':
      return onTrack(track, 'removed');
    case 'track.setVolume':
      return onTrack(track, 'volume', [{ field: '/volumeDb', name: 'Volume', value: level(real(params.volumeDb) ?? 0), write: (old) => (real(old) === null ? null : level(real(old)!)) }]);
    case 'track.setPan':
      return onTrack(track, 'pan', [{ field: '/pan', name: 'Pan', value: pan(real(params.pan) ?? 0), write: (old) => (real(old) === null ? null : pan(real(old)!)) }]);
    case 'track.setMute':
      return onTrack(track, 'mute', [{ name: params.mute ? 'Muted' : 'Unmuted', value: '' }]);
    case 'track.setSolo':
      return onTrack(track, 'solo', [{ name: params.solo ? 'Solo' : 'Solo off', value: '' }]);
    case 'track.setLocked':
      // "as is", as the timeline's column and the brief have it
      return onTrack(track, 'as is', [{ name: params.locked ? 'Left as is: the AI does not change it' : 'No longer left as is', value: '' }]);
    case 'track.routeTo':
      return onTrack(track, 'output', [{ name: 'Into', value: params.outputTrackId === null ? 'the master' : (found.track(params.outputTrackId)?.name ?? 'a bus') }]);
    case 'track.setSend': {
      const to = found.track(params.toTrackId)?.name ?? 'a track';
      const db = real(params.levelDb);
      return onTrack(track, `send to ${to}`, db === null ? [{ name: 'Send removed', value: '' }] : [{ field: '/levelDb', name: `To ${to}`, value: level(db), write: (old) => (real(old) === null ? null : level(real(old)!)) }]);
    }
    case 'clip.add':
      return onTrack(track, 'new clip');
    case 'clip.move':
      return onTrack(found.clipOn(params.clipId), 'clip moved');
    case 'clip.trim':
      return onTrack(found.clipOn(params.clipId), 'clip trimmed');
    case 'clip.split':
      return onTrack(found.clipOn(params.clipId), 'clip split');
    case 'clip.delete':
      return onTrack(found.clipOn(params.clipId), 'clip removed');
    case 'clip.setGain':
      return onTrack(found.clipOn(params.clipId), 'clip gain', [{ field: '/gainDb', name: 'Gain', value: level(real(params.gainDb) ?? 0), write: (old) => (real(old) === null ? null : level(real(old)!)) }]);
    case 'clip.setFades': {
      const set: Told['set'] = [];
      if (real(params.fadeInSeconds) !== null) set.push({ name: 'Fade in', value: seconds(real(params.fadeInSeconds)!) });
      if (real(params.fadeOutSeconds) !== null) set.push({ name: 'Fade out', value: seconds(real(params.fadeOutSeconds)!) });
      return onTrack(found.clipOn(params.clipId), 'fades', set);
    }
    case 'clip.setStretch':
      return onTrack(found.clipOn(params.clipId), 'stretch');
    case 'clip.setReversed':
      return onTrack(found.clipOn(params.clipId), params.reversed === true ? 'clip reversed' : 'clip the right way round');
    case 'plugin.insert': {
      const effect = effects.get(text(params.type) ?? '');
      // A third-party plugin is named by the project, where it is once it is in
      const made = found.plugin(params.id)?.plugin ?? (effect ? null : (track?.plugins.find((one) => one.plugin?.id === params.plugin) ?? null));
      const values = (params.parameters ?? {}) as Record<string, ParameterValue>;
      const set: Told['set'] = [{ name: params.bypass ? 'Added, bypassed' : 'Added', value: '' }];
      for (const parameter of effect?.parameters ?? []) if (parameter.id in values) set.push(switched(parameter, values[parameter.id]!) ?? { name: parameter.name, value: valueText(parameter, values[parameter.id]!, project) });
      return onTrack(track, made ? nameOf(made) : (effect?.name ?? 'plugin'), set);
    }
    case 'plugin.remove': {
      const at = found.plugin(params.pluginId);
      return onTrack(at?.track ?? null, at ? `${nameOf(at.plugin)} removed` : 'device removed');
    }
    case 'plugin.reorder': {
      const at = found.plugin(params.pluginId);
      return onTrack(at?.track ?? null, at ? nameOf(at.plugin) : 'device', [{ name: 'Moved to position', value: String((real(params.index) ?? 0) + 1) }]);
    }
    case 'plugin.bypass': {
      const at = found.plugin(params.pluginId);
      return onTrack(at?.track ?? null, at ? nameOf(at.plugin) : 'device', [{ name: params.bypass ? 'Bypassed' : 'Switched on', value: '' }]);
    }
    case 'plugin.setParameters': {
      const at = found.plugin(params.pluginId);
      const effect = at && effects.get(at.plugin.type);
      const values = (params.parameters ?? {}) as Record<string, ParameterValue>;
      const set: Told['set'] = [];
      for (const parameter of effect?.parameters ?? []) {
        if (!(parameter.id in values)) continue;
        const onOrOff = switched(parameter, values[parameter.id]!);
        if (onOrOff) {
          set.push(onOrOff);
          continue;
        }
        set.push({
          field: `/parameters/${parameter.id}`,
          name: parameter.name,
          value: valueText(parameter, values[parameter.id]!, project),
          write: (old) => (old === null || old === undefined ? null : valueText(parameter, old as ParameterValue, project)),
        });
      }
      return onTrack(at?.track ?? null, at ? nameOf(at.plugin) : 'device', set);
    }
    case 'plugin.setState': {
      const at = found.plugin(params.pluginId);
      return onTrack(at?.track ?? null, at ? nameOf(at.plugin) : 'plugin', [{ name: 'Set in its own window', value: '' }]);
    }
    case 'automation.setPoints': {
      const points = Array.isArray(params.points) ? params.points.length : 0;
      return onTrack(track, `${targetWords(params.target as AutomationTarget, project)} automation`, [{ name: count(points, 'point'), value: '' }]);
    }
    case 'automation.clear':
      return onTrack(track, `${targetWords(params.target as AutomationTarget, project)} automation removed`);
    default: {
      // A command this list has no words for yet is named as it is
      const [family = '', verb = ''] = command.split('.');
      return { track, where: track?.name ?? family.charAt(0).toUpperCase() + family.slice(1), thing: verb.replace(/([A-Z])/g, ' $1').toLowerCase(), set: [] };
    }
  }
}

const who: Record<LogEntry['source'], string> = { user: 'You', import: 'Import', agent: '', mcp: '' };

/** Hours and minutes of the day, where the person is: "14:31". */
export function timeOfDay(at: string): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return '';
  return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
}

// "−6.5 dB to −3.0 dB" says the unit twice: where both end in the same one, the first goes without it
function onceUnit(before: string, after: string): string {
  const unit = after.slice(after.indexOf(' ') + 1);
  const hasUnit = after.includes(' ') && !/\d/.test(unit);
  return hasUnit && before.endsWith(` ${unit}`) ? before.slice(0, -unit.length - 1) : before;
}

/** How many things an item says it set, before "and so many more". */
const saidAtMost = 3;

/** Is this line of the log a step that changed the project, and that the list shows? */
export const isStep = (entry: LogEntry): boolean => entry.command !== 'project.create' && entry.command !== 'history.checkpoint' && entry.command !== 'history.undo' && entry.command !== 'history.redo';

/**
 * The steps of the log as items, oldest first, as the stream shows them. The log comes newest first, as the engine
 * gives it, with detail.
 */
export function activityItems(history: readonly LogEntry[], project: Project, clock: (at: string) => string = timeOfDay): Item[] {
  const steps = history.filter(isStep);
  // What an undo takes back first is the latest step in effect. What a redo brings forward first is the step that
  // was taken back last: the earliest of those that can still come forward.
  const latestKept = steps.find((entry) => !entry.undone)?.seq;
  const firstBack = steps.findLast((entry) => entry.redoable)?.seq;

  return steps
    .map((entry): Item => {
      const params = entry.params ?? {};
      const asked: Asked[] = entry.command === 'batch.apply' ? ((params.commands as Asked[] | undefined) ?? (entry.commands ?? []).map((command) => ({ command, params: {} }))) : [{ command: entry.command, params }];
      const told = asked.map((one) => tell(one, project));

      // One track if all of it is about the same one, and one thing if all of it is the same thing
      const tracks = [...new Set(told.map((one) => one.track?.id ?? one.where))];
      const things = [...new Set(told.map((one) => one.thing))];
      const where = tracks.length === 1 ? told[0]!.where : told.every((one) => one.track) ? count(tracks.length, 'track') : 'Several things';
      const thing = things.length === 1 ? things[0]! : count(told.length, 'change');
      const only = tracks.length === 1 ? (told[0]!.track ?? null) : (told.find((one) => one.track)?.track ?? null);

      // The value from before is said where the log leaves no doubt which one it is: the step set that kind of
      // value once, and took one such value away.
      const was = entry.was ?? [];
      const all = told.flatMap((one) => one.set.map((set) => ({ ...set, on: tracks.length > 1 && one.track ? one.track.name : '' })));
      const said = all.map((set) => {
        let before: string | null = null;
        if (set.field && set.write && all.filter((other) => other.field === set.field).length === 1) {
          const olds = was.filter((old) => old.path.endsWith(set.field!));
          if (olds.length === 1 && olds[0]!.value !== undefined) before = set.write(olds[0]!.value);
        }
        const value = before !== null && before !== set.value ? `${onceUnit(before, set.value)} to ${set.value}` : set.value;
        return [set.on, set.name, value].filter(Boolean).join(' ');
      });
      const shown = said.length > saidAtMost ? [...said.slice(0, saidAtMost), `and ${said.length - saidAtMost} more`] : said;

      return {
        seq: entry.seq,
        revision: entry.revision,
        source: entry.source,
        at: entry.at,
        state: entry.undone ? 'reverted' : 'kept',
        what: [who[entry.source], where, thing].filter(Boolean).join(dot),
        reason: entry.reason ?? null,
        said: shown.length ? shown.join(dot) : null,
        time: clock(entry.at),
        trackId: only?.id ?? null,
        undo: entry.undone ? null : entry.seq === latestKept ? 'this' : 'to',
        redo: entry.redoable ? (entry.seq === firstBack ? 'this' : 'to') : null,
      };
    })
    .reverse();
}

/** How many steps in effect lie after a place in the log and up to another: what two checkpoints differ by. */
export function stepsBetween(history: readonly LogEntry[], fromSeq: number, toSeq: number): { steps: number; tracks: number } | null {
  const [low, high] = fromSeq <= toSeq ? [fromSeq, toSeq] : [toSeq, fromSeq];
  // Only what the window holds of the log can be counted
  const oldest = history.at(-1)?.seq ?? Infinity;
  if (low + 1 < oldest && high > low) return null;
  const between = history.filter((entry) => isStep(entry) && !entry.undone && entry.seq > low && entry.seq <= high);
  const tracks = new Set(between.flatMap((entry) => entry.ids.filter((id) => id.startsWith('trk_'))));
  return { steps: between.length, tracks: tracks.size };
}
