// What the reader returns: a plain object that says what a Live Set holds.
// Every string that comes from the Set is untrusted text. Print it with `printable`.
import type { ClipKind, ClipView, DeviceKind, PluginFormat, TrackKind } from './known.ts';

export interface LiveSetSummary {
  /** The file that was read, as an absolute path. */
  file: string;
  /** The folder sample references were resolved against. */
  projectFolder: string;
  /** The size of the XML after unpacking, in bytes. */
  unpackedBytes: number;
  version: LiveVersion;
  /** What a person should know before trusting the rest. Safe to print. */
  warnings: string[];
  tempo: Tempo;
  timeSignature: TimeSignature | null;
  locators: Locator[];
  /** In the Set's order, with the main track last. */
  tracks: Track[];
  /** Each sample file that an audio clip refers to, once. */
  samples: Sample[];
  totals: Totals;
  /** Elements the reader does not know. They were skipped. */
  skipped: Skipped[];
}

export interface LiveVersion {
  /** The root element's Creator attribute, such as "Ableton Live 11.3.4". */
  creator: string | null;
  majorVersion: string | null;
  minorVersion: string | null;
  /** The Live version, when it can be told. */
  live: { major: number; minor: number; patch: number | null } | null;
  /** True for Live 11 and 12. */
  supported: boolean;
}

export interface Tempo {
  /** The Set's tempo in beats per minute. */
  bpm: number | null;
  /** Set when the tempo is automated and takes more than one value. */
  changes: { points: number; lowest: number; highest: number } | null;
}

export interface TimeSignature {
  numerator: number;
  denominator: number;
  /** True when the time signature is automated and takes more than one value. */
  changes: boolean;
}

export interface Locator {
  name: string;
  /** In beats from the start. */
  time: number | null;
}

export interface Track {
  kind: TrackKind;
  /** The track element's name, such as AudioTrack. */
  element: string;
  id: number | null;
  name: string;
  /** The Id of the group track this track is in. */
  groupId: number | null;
  /** That group track's name. Null when the track is in no group, or the group was not found. */
  groupName: string | null;
  /** An index into Live's colour palette. */
  colorIndex: number | null;
  frozen: boolean;
  arrangementClips: Clip[];
  sessionClips: Clip[];
  takeLanes: TakeLane[];
  /** Every device on the track, in order. Devices inside a rack follow the rack, one level deeper. */
  devices: Device[];
}

export interface TakeLane {
  name: string;
  clips: Clip[];
}

export interface Clip {
  kind: ClipKind;
  view: ClipView;
  /** Empty for MIDI clips: they are counted, not read. */
  name: string;
  /** In beats. */
  start: number | null;
  end: number | null;
  /** Null for MIDI clips. */
  warped: boolean | null;
  warpMarkers: number;
  /** An index into the summary's `samples`. Null when the clip refers to no file. */
  sample: number | null;
}

export interface Device {
  kind: DeviceKind;
  /** The device element's name, such as Eq8 or PluginDevice. */
  element: string;
  /** 0 on the track itself, 1 inside a rack, and so on. */
  depth: number;
  /** Set for third-party plugins only. The plugin is never loaded. */
  plugin: { format: PluginFormat; name: string | null } | null;
}

/**
 * found: the file is there. missing: it should be inside the project folder or an approved folder
 * and is not. outside: the reference points elsewhere, and was not followed. no-path: the
 * reference holds no usable path.
 */
export type SampleStatus = 'found' | 'missing' | 'outside' | 'no-path';

export interface Sample {
  /** The file's name without its folders. */
  name: string;
  relativePathType: number | null;
  relativePath: string | null;
  absolutePath: string | null;
  /** How many audio clips refer to it. */
  clips: number;
  status: SampleStatus;
}

export interface Totals {
  tracks: Record<TrackKind, number>;
  audioClips: { arrangement: number; session: number; takeLanes: number; warped: number };
  midiClips: number;
  samples: Record<SampleStatus, number>;
}

export interface Skipped {
  /** Where and what, such as "LiveSet/SomethingNew". */
  path: string;
  count: number;
}
