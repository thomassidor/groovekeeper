// Follows the XML of a Live Set element by element and keeps what the summary needs.
// It is fed by a streaming parser, so the document is never held as a whole.
//
// Most of a Set is of no interest here: view state, device settings, automation. When an element
// opens that nothing is read from, everything below it is passed over without a look.
import { LiveSetError } from './errors.ts';
import {
  AUDIO_CLIP_CHILDREN, CLIP_ELEMENTS, CLIP_LISTS, FILE_REF_CHILDREN, LIVE_SET_CHILDREN, MAIN_TRACK_ELEMENTS,
  PLUGIN_INFO_ELEMENTS, PLUGIN_NAME_ELEMENTS, ROOT, ROOT_CHILDREN, TRACK_CHILDREN, TRACK_ELEMENTS, deviceKind,
} from './known.ts';
import type { ClipView, TrackKind } from './known.ts';
import type { SampleReference } from './samples.ts';
import type { Clip, Device, Locator, Skipped, TakeLane, Track } from './summary.ts';

type Attributes = Record<string, string>;

/** One automation envelope of the main track: what it points at and the values it takes. */
interface Envelope {
  target: number | null;
  points: number;
  lowest: number;
  highest: number;
}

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
  tempo: Automated;
  timeSignature: Automated;
  /** The main track's envelopes, by the id each points at. */
  envelopes: Map<number, Envelope>;
  skipped: Skipped[];
}

// Paths below a track element that lead to something the reader wants. An element on none of
// them is passed over.
const TRACK_WAYS = new Set<string>();
for (const path of [...CLIP_LISTS.keys(), 'Name/EffectiveName', 'Name/UserName', 'TakeLanes/TakeLanes/TakeLane/Name', 'DeviceChain/DeviceChain/Devices']) {
  const steps = path.split('/');
  for (let n = 1; n <= steps.length; n++) TRACK_WAYS.add(steps.slice(0, n).join('/'));
}
// The same for the main track, which also holds the tempo and the time signature.
const MAIN_TRACK_WAYS = new Set(TRACK_WAYS);
for (const path of [
  'AutomationEnvelopes/Envelopes/AutomationEnvelope/EnvelopeTarget/PointeeId',
  'AutomationEnvelopes/Envelopes/AutomationEnvelope/Automation/Events',
  'DeviceChain/Mixer/Tempo/Manual', 'DeviceChain/Mixer/Tempo/AutomationTarget',
  'DeviceChain/Mixer/TimeSignature/Manual', 'DeviceChain/Mixer/TimeSignature/AutomationTarget',
]) {
  const steps = path.split('/');
  for (let n = 1; n <= steps.length; n++) MAIN_TRACK_WAYS.add(steps.slice(0, n).join('/'));
}
const ENVELOPE = 'AutomationEnvelopes/Envelopes/AutomationEnvelope';
const DEVICES = 'DeviceChain/DeviceChain/Devices';
const TAKE_LANE = 'TakeLanes/TakeLanes/TakeLane';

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
    root: {}, sawLiveSet: false, tracks: [], locators: [], samples: [],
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
    this.#skipped.set(path, (this.#skipped.get(path) ?? 0) + 1);
    this.#passOver = depth;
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
    this.#track = {
      kind, element, id: number(attributes.Id), name: '', groupId: null, groupName: null, colorIndex: null, frozen: false,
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
      case TAKE_LANE: track.takeLanes.push((this.#lane = { name: '', clips: [] })); break;
      case `${TAKE_LANE}/Name`: if (this.#lane) this.#lane.name = attributes.Value ?? ''; break;
      case ENVELOPE: this.#envelope = { target: null, points: 0, lowest: Infinity, highest: -Infinity }; break;
      case `${ENVELOPE}/EnvelopeTarget/PointeeId`: if (this.#envelope) this.#envelope.target = number(attributes.Value); break;
      case 'DeviceChain/Mixer/Tempo/Manual': this.#result.tempo.value = number(attributes.Value); break;
      case 'DeviceChain/Mixer/Tempo/AutomationTarget': this.#result.tempo.target = number(attributes.Id); break;
      case 'DeviceChain/Mixer/TimeSignature/Manual': this.#result.timeSignature.value = number(attributes.Value); break;
      case 'DeviceChain/Mixer/TimeSignature/AutomationTarget': this.#result.timeSignature.target = number(attributes.Id); break;
    }
  }

  #point(attributes: Attributes): void {
    const value = number(attributes.Value);
    const envelope = this.#envelope;
    if (value === null || !envelope) return;
    envelope.points++;
    envelope.lowest = Math.min(envelope.lowest, value);
    envelope.highest = Math.max(envelope.highest, value);
  }

  #endEnvelope(): void {
    const envelope = this.#envelope;
    if (envelope && envelope.target !== null && envelope.points) this.#result.envelopes.set(envelope.target, envelope);
    this.#envelope = null;
  }

  #startClip(view: ClipView, name: string, attributes: Attributes, depth: number): void {
    const track = this.#track!;
    const kind = CLIP_ELEMENTS.get(name);
    if (!kind) return this.#skip(`${track.element}/${view} clips/${name}`, depth);
    const clip: Clip = { kind, view, name: '', start: number(attributes.Time), end: null, warped: null, warpMarkers: 0, sample: null };
    if (view === 'arrangement') track.arrangementClips.push(clip);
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
    const below = depth - this.#clipDepth;
    const parent = this.#open[depth - 2];
    if (below === 1) {
      if (!AUDIO_CLIP_CHILDREN.has(name)) return this.#skip(`AudioClip/${name}`, depth);
      if (name === 'Name') clip.name = attributes.Value ?? '';
      else if (name === 'CurrentStart') clip.start = number(attributes.Value) ?? clip.start;
      else if (name === 'CurrentEnd') clip.end = number(attributes.Value);
      else if (name === 'IsWarped') clip.warped = attributes.Value === 'true';
      if (name !== 'WarpMarkers' && name !== 'SampleRef') this.#passOver = depth;
      return;
    }
    if (below === 2) {
      if (parent === 'WarpMarkers' && name === 'WarpMarker') clip.warpMarkers++;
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
    const key = JSON.stringify([reference.relativePathType, reference.relativePath, reference.absolutePath]);
    let index = this.#sampleIndex.get(key);
    if (index === undefined) {
      index = this.#result.samples.push({ ...reference, clips: 0 }) - 1;
      this.#sampleIndex.set(key, index);
    }
    this.#result.samples[index]!.clips++;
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
      this.#result.locators.push(this.#locator);
    } else {
      if (name === 'Name' && this.#locator) this.#locator.name = attributes.Value ?? '';
      else if (name === 'Time' && this.#locator) this.#locator.time = number(attributes.Value);
      this.#passOver = depth;
    }
  }
}
