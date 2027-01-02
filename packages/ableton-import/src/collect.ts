// Follows the XML of a Live Set element by element and keeps what the summary needs.
// It is fed by a streaming parser, so the document is never held as a whole.
//
// Most of a Set is of no interest here: view state, device settings, automation. When an element
// opens that nothing is read from, everything below it is passed over without a look.
import { LiveSetError } from './errors.ts';

/** Far more than any Live Set holds, and few enough that reading a file made to be huge ends before the memory does. */
const MOST_TRACKS = 5000;
const MOST_CLIPS = 500_000;
const MOST_SAMPLES = 100_000;
const MOST_SKIPPED_KINDS = 10_000;
// Of these a real set holds tens or hundreds. A file made to hold millions is not read to its end.
const MOST_DEVICES = 50_000;
const MOST_LOCATORS = 20_000;
const MOST_LANES = 50_000;
const MOST_SENDS = 100_000;
import {
  AUDIO_CLIP_CHILDREN, CLIP_ELEMENTS, CLIP_LISTS, FILE_REF_CHILDREN, LIVE_SET_CHILDREN, MAIN_TRACK_ELEMENTS,
  PLUGIN_INFO_ELEMENTS, PLUGIN_NAME_ELEMENTS, ROOT, ROOT_CHILDREN, TRACK_CHILDREN, TRACK_ELEMENTS, deviceKind,
} from './known.ts';
import type { ClipView, TrackKind } from './known.ts';
import type { SampleReference } from './samples.ts';
import type { Clip, ClipDetail, Device, Locator, Skipped, TakeLane, Track } from './summary.ts';

type Attributes = Record<string, string>;

/** One automation envelope of the main track: what it points at and the values it takes. */
interface Envelope {
  target: number | null;
  points: number;
  lowest: number;
  highest: number;
  /** The points themselves, up to a limit: where and what value. */
  events: { time: number; value: number }[];
}

/** No more points of one envelope are kept than this. A tempo map takes 2000. */
const MOST_EVENTS = 20000;
/** No more warp markers of one clip are kept than this: what a clip of the project may hold. */
const MOST_MARKERS = 20000;

/** A value on the main track's mixer with the id automation points at. */
interface Automated {
  value: number | null;
  target: number | null;
}

export interface CollectedSample extends SampleReference {
  clips: number;
}

export interface Collected {
  root: Attributes;
  sawLiveSet: boolean;
  tracks: Track[];
  locators: Locator[];
  samples: CollectedSample[];
  /** The files Live rendered for frozen tracks. Kept apart: they are not samples of the Set's clips. */
  frozenSamples: CollectedSample[];
  tempo: Automated;
  timeSignature: Automated;
  /** The main track's envelopes, by the id each points at. */
  envelopes: Map<number, Envelope>;
  skipped: Skipped[];
}

// Paths below a track element that lead to something the reader wants. An element on none of
// them is passed over.
const TRACK_WAYS = new Set<string>();
for (const path of [
  ...CLIP_LISTS.keys(), 'Name/EffectiveName', 'Name/UserName', 'TakeLanes/TakeLanes/TakeLane/Name', 'DeviceChain/DeviceChain/Devices',
  'DeviceChain/FreezeSequencer/Sample/ArrangerAutomation/Events',
  'DeviceChain/Mixer/Volume/Manual', 'DeviceChain/Mixer/Pan/Manual', 'DeviceChain/Mixer/Speaker/Manual',
  'DeviceChain/Mixer/Sends/TrackSendHolder/Send/Manual', 'DeviceChain/Mixer/Sends/TrackSendHolder/Active',
  'DeviceChain/Mixer/Volume/AutomationTarget', 'DeviceChain/Mixer/Pan/AutomationTarget',
  'AutomationEnvelopes/Envelopes/AutomationEnvelope/EnvelopeTarget/PointeeId',
  'AutomationEnvelopes/Envelopes/AutomationEnvelope/Automation/Events',
]) {
  const steps = path.split('/');
  for (let n = 1; n <= steps.length; n++) TRACK_WAYS.add(steps.slice(0, n).join('/'));
}
// The same for the main track, which also holds the tempo and the time signature.
const MAIN_TRACK_WAYS = new Set(TRACK_WAYS);
for (const path of [
  'DeviceChain/Mixer/Tempo/Manual', 'DeviceChain/Mixer/Tempo/AutomationTarget',
  'DeviceChain/Mixer/TimeSignature/Manual', 'DeviceChain/Mixer/TimeSignature/AutomationTarget',
]) {
  const steps = path.split('/');
  for (let n = 1; n <= steps.length; n++) MAIN_TRACK_WAYS.add(steps.slice(0, n).join('/'));
}
const ENVELOPE = 'AutomationEnvelopes/Envelopes/AutomationEnvelope';
const DEVICES = 'DeviceChain/DeviceChain/Devices';
const TAKE_LANE = 'TakeLanes/TakeLanes/TakeLane';
const FROZEN_CLIPS = 'DeviceChain/FreezeSequencer/Sample/ArrangerAutomation/Events';
const SEND = 'DeviceChain/Mixer/Sends/TrackSendHolder';

const truth = (text: string | undefined): boolean | null => (text === 'true' ? true : text === 'false' ? false : null);

const number = (text: string | undefined): number | null => {
  if (text === undefined || text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

export class Collector {
  readonly #maxDepth: number;
  /** The names of the open elements, outermost first. */
  readonly #open: string[] = [];
  /** While not 0: the depth of an element whose content is passed over. */
  #passOver = 0;

  readonly #result: Collected = {
    root: {}, sawLiveSet: false, tracks: [], locators: [], samples: [], frozenSamples: [],
    tempo: { value: null, target: null }, timeSignature: { value: null, target: null },
    envelopes: new Map(), skipped: [],
  };
  readonly #skipped = new Map<string, number>();
  readonly #sampleIndex = new Map<string, number>();

  #track: Track | null = null;
  #trackDepth = 0;
  #userName = '';
  /** For each open element inside a track: its path below the track element. */
  readonly #paths: string[] = [];
  #lane: TakeLane | null = null;
  #envelope: Envelope | null = null;

  #clip: Clip | null = null;
  #clipDepth = 0;
  /** The targets of the track's envelopes that take more than one value, and the targets of its volume and pan. */
  readonly #changing = new Set<number>();
  #volumeTarget: number | null = null;
  #panTarget: number | null = null;
  /** False while reading a frozen track's rendered clip: its file goes into the list of rendered files. */
  #countSample = true;
  readonly #counted = { tracks: 0, clips: 0, samples: 0, devices: 0, locators: 0, 'take lanes': 0, sends: 0 };
  #fileRef: SampleReference | null = null;

  /** The devices that are open, outermost first, with the depth each opened at. */
  readonly #devices: { device: Device; depth: number }[] = [];
  #locator: Locator | null = null;

  constructor(maxDepth: number) {
    this.#maxDepth = maxDepth;
  }

  result(): Collected {
    this.#result.skipped = [...this.#skipped].map(([path, count]) => ({ path, count }));
    return this.#result;
  }

  #skip(path: string, depth: number): void {
    // A made-up file could name a new kind of element every time: past the limit they are counted together
    const key = this.#skipped.has(path) || this.#skipped.size < MOST_SKIPPED_KINDS ? path : 'other elements';
    this.#skipped.set(key, (this.#skipped.get(key) ?? 0) + 1);
    this.#passOver = depth;
  }

  /** A Live Set holds hundreds of tracks and thousands of clips at most. A file with far more is made up to fill the memory. */
  #count(what: 'tracks' | 'clips' | 'samples' | 'devices' | 'locators' | 'take lanes' | 'sends', most: number): void {
    if (++this.#counted[what] > most) throw new LiveSetError('too-large', `The file holds more than ${most.toLocaleString('en-US')} ${what}. A Live Set does not.`);
  }

  opened(name: string, attributes: Attributes): void {
    const open = this.#open;
    open.push(name);
    const depth = open.length;
    if (depth > this.#maxDepth) throw new LiveSetError('too-deep', `Elements are nested deeper than ${this.#maxDepth} levels. A Live Set is not.`);
    if (this.#passOver) return;

    if (depth === 1) {
      if (name !== ROOT) throw new LiveSetError('not-live-set', 'This is XML, but not a Live Set: the outermost element is not "Ableton".');
      this.#result.root = attributes;
    } else if (depth === 2) {
      if (!ROOT_CHILDREN.has(name)) this.#skip(`${ROOT}/${name}`, depth);
      else this.#result.sawLiveSet = true;
    } else if (this.#track) {
      if (this.#clip) this.#inClip(name, attributes, depth);
      else if (this.#devices.length || this.#paths[this.#paths.length - 1] === DEVICES) this.#inDevices(name, attributes, depth);
      else this.#inTrack(name, attributes, depth);
    } else if (depth === 3) {
      if (MAIN_TRACK_ELEMENTS.has(name)) this.#startTrack('main', name, attributes, depth);
      else if (!LIVE_SET_CHILDREN.has(name)) this.#skip(`LiveSet/${name}`, depth);
      else if (name !== 'Tracks' && name !== 'Locators') this.#passOver = depth;
    } else if (open[2] === 'Tracks') {
      const kind = TRACK_ELEMENTS.get(name);
      if (kind) this.#startTrack(kind, name, attributes, depth);
      else this.#skip(`Tracks/${name}`, depth);
    } else {
      this.#inLocators(name, attributes, depth);
    }
  }

  closed(): void {
    const depth = this.#open.length;
    this.#open.pop();
    if (this.#passOver) {
      if (depth === this.#passOver) this.#passOver = 0;
      else return;
    }
    if (!this.#track) {
      if (depth === 5) this.#locator = null;
      return;
    }
    if (this.#clip) {
      if (depth === this.#clipDepth) this.#clip = null;
      else if (this.#fileRef && depth === this.#clipDepth + 2) this.#endFileRef();
      return;
    }
    const device = this.#devices[this.#devices.length - 1];
    if (device && depth === device.depth) {
      this.#devices.pop();
      return;
    }
    if (depth === this.#trackDepth) {
      this.#endTrack();
      if (!this.#track.name) this.#track.name = this.#userName;
      this.#track = null;
      this.#paths.length = 0;
      return;
    }
    // Only an element on one of the ways has a path to take away.
    if (this.#paths.length !== depth - this.#trackDepth) return;
    const path = this.#paths.pop();
    if (path === TAKE_LANE) this.#lane = null;
    else if (path === ENVELOPE) this.#endEnvelope();
  }

  #startTrack(kind: TrackKind, element: string, attributes: Attributes, depth: number): void {
    this.#count('tracks', MOST_TRACKS);
    this.#track = {
      kind, element, id: number(attributes.Id), name: '', groupId: null, groupName: null, colorIndex: null, frozen: false,
      frozenClips: [], mixer: { volume: null, pan: null, on: null, sends: [] }, automation: { settings: 0, volume: false, pan: false },
      arrangementClips: [], sessionClips: [], takeLanes: [], devices: [],
    };
    this.#trackDepth = depth;
    this.#userName = '';
    this.#result.tracks.push(this.#track);
  }

  #inTrack(name: string, attributes: Attributes, depth: number): void {
    const track = this.#track!;
    const parent = this.#paths[this.#paths.length - 1];
    const path = parent === undefined ? name : `${parent}/${name}`;

    if (parent === undefined) {
      if (!TRACK_CHILDREN.has(name)) return this.#skip(`${track.element}/${name}`, depth);
      if (name === 'Color') track.colorIndex = number(attributes.Value);
      else if (name === 'TrackGroupId') track.groupId = number(attributes.Value);
      else if (name === 'Freeze') track.frozen = attributes.Value === 'true';
    } else {
      const view = CLIP_LISTS.get(parent);
      if (view) return this.#startClip(view, name, attributes, depth);
      if (parent === FROZEN_CLIPS) return this.#startClip('frozen', name, attributes, depth);
    }

    if (!(track.kind === 'main' ? MAIN_TRACK_WAYS : TRACK_WAYS).has(path)) {
      // An event of the main track's automation is not on any path: read it here.
      if (this.#envelope && parent === `${ENVELOPE}/Automation/Events`) this.#point(attributes);
      this.#passOver = depth;
      return;
    }
    this.#paths.push(path);

    switch (path) {
      case 'Name/EffectiveName': track.name = attributes.Value ?? ''; break;
      case 'Name/UserName': this.#userName = attributes.Value ?? ''; break;
      case TAKE_LANE: this.#count('take lanes', MOST_LANES); track.takeLanes.push((this.#lane = { name: '', clips: [] })); break;
      case `${TAKE_LANE}/Name`: if (this.#lane) this.#lane.name = attributes.Value ?? ''; break;
      case ENVELOPE: this.#envelope = { target: null, points: 0, lowest: Infinity, highest: -Infinity, events: [] }; break;
      case 'DeviceChain/Mixer/Volume/AutomationTarget': this.#volumeTarget = number(attributes.Id); break;
      case 'DeviceChain/Mixer/Pan/AutomationTarget': this.#panTarget = number(attributes.Id); break;
      case 'DeviceChain/Mixer/Volume/Manual': track.mixer.volume = number(attributes.Value); break;
      case 'DeviceChain/Mixer/Pan/Manual': track.mixer.pan = number(attributes.Value); break;
      case 'DeviceChain/Mixer/Speaker/Manual': track.mixer.on = truth(attributes.Value); break;
      case SEND: this.#count('sends', MOST_SENDS); track.mixer.sends.push({ level: null, active: null }); break;
      case `${SEND}/Send/Manual`: { const send = track.mixer.sends.at(-1); if (send) send.level = number(attributes.Value); break; }
      case `${SEND}/Active`: { const send = track.mixer.sends.at(-1); if (send) send.active = truth(attributes.Value); break; }
      case `${ENVELOPE}/EnvelopeTarget/PointeeId`: if (this.#envelope) this.#envelope.target = number(attributes.Value); break;
      case 'DeviceChain/Mixer/Tempo/Manual': this.#result.tempo.value = number(attributes.Value); break;
      case 'DeviceChain/Mixer/Tempo/AutomationTarget': this.#result.tempo.target = number(attributes.Id); break;
      case 'DeviceChain/Mixer/TimeSignature/Manual': this.#result.timeSignature.value = number(attributes.Value); break;
      case 'DeviceChain/Mixer/TimeSignature/AutomationTarget': this.#result.timeSignature.target = number(attributes.Id); break;
    }
  }

  #point(attributes: Attributes): void {
    // (A switch's line holds "true" and "false": on and off, which change something as much as a number does)
    const value = number(attributes.Value) ?? (attributes.Value === 'true' ? 1 : attributes.Value === 'false' ? 0 : null);
    const envelope = this.#envelope;
    if (value === null || !envelope) return;
    envelope.points++;
    envelope.lowest = Math.min(envelope.lowest, value);
    envelope.highest = Math.max(envelope.highest, value);
    // The points themselves are kept for the main track only: the tempo's. Of the others, that they change something.
    const time = number(attributes.Time);
    if (time !== null && this.#track?.kind === 'main' && envelope.events.length < MOST_EVENTS) envelope.events.push({ time, value });
  }

  #endEnvelope(): void {
    const envelope = this.#envelope;
    this.#envelope = null;
    if (!envelope || envelope.target === null || !envelope.points) return;
    // An envelope whose points all hold one value changes nothing
    if (envelope.lowest !== envelope.highest) this.#changing.add(envelope.target);
    if (this.#track?.kind === 'main') this.#result.envelopes.set(envelope.target, envelope);
  }

  /** At the end of a track: which of its settings are automated. The targets may come before or after the envelopes. */
  #endTrack(): void {
    const track = this.#track;
    if (track) {
      track.automation = {
        settings: this.#changing.size,
        volume: this.#volumeTarget !== null && this.#changing.has(this.#volumeTarget),
        pan: this.#panTarget !== null && this.#changing.has(this.#panTarget),
      };
    }
    this.#changing.clear();
    this.#volumeTarget = null;
    this.#panTarget = null;
  }

  #startClip(view: ClipView | 'frozen', name: string, attributes: Attributes, depth: number): void {
    const track = this.#track!;
    const kind = CLIP_ELEMENTS.get(name);
    if (!kind) return this.#skip(`${track.element}/${view} clips/${name}`, depth);
    this.#count('clips', MOST_CLIPS);
    const detail: ClipDetail | null = kind === 'midi' ? null : {
      loop: { start: null, end: null, startRelative: null, on: null }, markers: [],
      fades: { inLength: null, outLength: null, on: null, defaultIn: null, defaultOut: null },
      pitchCoarse: null, pitchFine: null, volume: null, disabled: false, warpMode: null, sampleFrames: null, sampleRate: null,
    };
    // A frozen track's rendered clips sit where its arrangement would: they are kept apart and not counted as clips
    const clip: Clip = { kind, view: view === 'frozen' ? 'arrangement' : view, name: '', start: number(attributes.Time), end: null, warped: null, warpMarkers: 0, sample: null, detail };
    this.#countSample = view !== 'frozen';
    if (view === 'frozen') track.frozenClips.push(clip);
    else if (view === 'arrangement') track.arrangementClips.push(clip);
    else if (view === 'session') track.sessionClips.push(clip);
    else this.#lane?.clips.push(clip);
    // MIDI clips are counted. Nothing in them is read.
    if (kind === 'midi') {
      this.#passOver = depth;
      return;
    }
    this.#clip = clip;
    this.#clipDepth = depth;
  }

  #inClip(name: string, attributes: Attributes, depth: number): void {
    const clip = this.#clip!;
    const detail = clip.detail!;
    const below = depth - this.#clipDepth;
    const parent = this.#open[depth - 2];
    if (below === 1) {
      if (!AUDIO_CLIP_CHILDREN.has(name)) return this.#skip(`AudioClip/${name}`, depth);
      if (name === 'Name') clip.name = attributes.Value ?? '';
      else if (name === 'CurrentStart') clip.start = number(attributes.Value) ?? clip.start;
      else if (name === 'CurrentEnd') clip.end = number(attributes.Value);
      else if (name === 'IsWarped') clip.warped = attributes.Value === 'true';
      else if (name === 'PitchCoarse') detail.pitchCoarse = number(attributes.Value);
      else if (name === 'PitchFine') detail.pitchFine = number(attributes.Value);
      else if (name === 'SampleVolume') detail.volume = number(attributes.Value);
      else if (name === 'Disabled') detail.disabled = attributes.Value === 'true';
      else if (name === 'WarpMode') detail.warpMode = number(attributes.Value);
      else if (name === 'Fade') detail.fades.on = truth(attributes.Value);
      if (name !== 'WarpMarkers' && name !== 'SampleRef' && name !== 'Loop' && name !== 'Fades') this.#passOver = depth;
      return;
    }
    if (below === 2) {
      if (parent === 'WarpMarkers' && name === 'WarpMarker') {
        clip.warpMarkers++;
        const seconds = number(attributes.SecTime), beats = number(attributes.BeatTime);
        if (seconds !== null && beats !== null && detail.markers.length < MOST_MARKERS) detail.markers.push({ seconds, beats });
      } else if (parent === 'Loop') {
        if (name === 'LoopStart') detail.loop.start = number(attributes.Value);
        else if (name === 'LoopEnd') detail.loop.end = number(attributes.Value);
        else if (name === 'StartRelative') detail.loop.startRelative = number(attributes.Value);
        else if (name === 'LoopOn') detail.loop.on = truth(attributes.Value);
      } else if (parent === 'Fades') {
        if (name === 'FadeInLength') detail.fades.inLength = number(attributes.Value);
        else if (name === 'FadeOutLength') detail.fades.outLength = number(attributes.Value);
        else if (name === 'IsDefaultFadeIn') detail.fades.defaultIn = truth(attributes.Value);
        else if (name === 'IsDefaultFadeOut') detail.fades.defaultOut = truth(attributes.Value);
      } else if (parent === 'SampleRef') {
        if (name === 'DefaultDuration') detail.sampleFrames = number(attributes.Value);
        else if (name === 'DefaultSampleRate') detail.sampleRate = number(attributes.Value);
      }
      if (parent === 'SampleRef' && name === 'FileRef') this.#fileRef = { relativePathType: null, relativePath: null, absolutePath: null };
      else this.#passOver = depth;
      return;
    }
    // Inside SampleRef/FileRef.
    const reference = this.#fileRef!;
    if (!FILE_REF_CHILDREN.has(name)) return this.#skip(`FileRef/${name}`, depth);
    if (name === 'RelativePathType') reference.relativePathType = number(attributes.Value);
    else if (name === 'RelativePath') reference.relativePath = attributes.Value || null;
    else if (name === 'Path') reference.absolutePath = attributes.Value || null;
    this.#passOver = depth;
  }

  #endFileRef(): void {
    const reference = this.#fileRef!;
    this.#fileRef = null;
    if (!reference.relativePath && !reference.absolutePath) return;
    // A frozen track's rendered clip points into the list of rendered files, any other clip into the samples
    const list = this.#countSample ? this.#result.samples : this.#result.frozenSamples;
    const key = JSON.stringify([this.#countSample, reference.relativePathType, reference.relativePath, reference.absolutePath]);
    let index = this.#sampleIndex.get(key);
    if (index === undefined) {
      this.#count('samples', MOST_SAMPLES);
      index = list.push({ ...reference, clips: 0 }) - 1;
      this.#sampleIndex.set(key, index);
    }
    list[index]!.clips++;
    this.#clip!.sample = index;
  }

  #inDevices(name: string, attributes: Attributes, depth: number): void {
    const open = this.#open;
    const parent = open[depth - 2];
    const inner = this.#devices[this.#devices.length - 1];
    // A device is a child of the track's Devices, or of the Devices of a chain inside a rack.
    if (parent === 'Devices' && (!inner || open[depth - 3]?.endsWith('DeviceChain'))) {
      const kind = deviceKind(name);
      const device: Device = { kind, element: name, depth: this.#devices.length, plugin: kind === 'plugin' ? { format: 'unknown', name: null } : null };
      this.#count('devices', MOST_DEVICES);
      this.#track!.devices.push(device);
      this.#devices.push({ device, depth });
      // Only a rack holds other devices, and only a plugin has a name to read.
      if (kind !== 'rack' && kind !== 'plugin') this.#passOver = depth;
      return;
    }
    if (!inner?.device.plugin) return; // Inside a rack: keep looking for its devices.
    const plugin = inner.device.plugin;
    const below = depth - inner.depth;
    if (below === 1) {
      if (name !== 'PluginDesc') this.#passOver = depth;
    } else if (below === 2) {
      const format = PLUGIN_INFO_ELEMENTS.get(name);
      if (format) plugin.format = format;
      else this.#skip(`PluginDesc/${name}`, depth);
    } else {
      if (PLUGIN_NAME_ELEMENTS.has(name) && plugin.name === null) plugin.name = attributes.Value ?? null;
      this.#passOver = depth;
    }
  }

  #inLocators(name: string, attributes: Attributes, depth: number): void {
    if (depth === 4) {
      if (name !== 'Locators') this.#skip(`Locators/${name}`, depth);
    } else if (depth === 5) {
      if (name !== 'Locator') return this.#skip(`Locators/${name}`, depth);
      this.#locator = { name: '', time: null };
      this.#count('locators', MOST_LOCATORS);
      this.#result.locators.push(this.#locator);
    } else {
      if (name === 'Name' && this.#locator) this.#locator.name = attributes.Value ?? '';
      else if (name === 'Time' && this.#locator) this.#locator.time = number(attributes.Value);
      this.#passOver = depth;
    }
  }
}
