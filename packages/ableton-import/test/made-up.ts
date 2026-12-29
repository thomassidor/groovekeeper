// Builds small Live Sets for the tests. Everything here is MADE UP: the XML is written by hand
// from the element names the reader knows, and no part of it comes from a Set that Live wrote.
// It is far smaller than a real Set and leaves out almost everything Live would write.
//
// These fixtures test the reader's own logic and its limits. They can't show that the reader
// understands what Live writes. For that, the importer's tests in M3 need Sets made in Live 11
// and 12 by a person (SPEC section 16).
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Text made safe for an attribute value. */
export const x = (text: string | number): string => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

export interface MadeUpSample {
  /** RelativePathType. 3 means the path starts at the project folder. */
  type?: number;
  relative?: string;
  absolute?: string;
  /** Extra XML inside FileRef. */
  extra?: string;
}

export interface MadeUpAudioClip {
  name?: string;
  start?: number;
  end?: number;
  warped?: boolean;
  /** So many markers, a second and two beats apart: 120 BPM. */
  markers?: number;
  /** Or the markers themselves. */
  markerList?: { seconds: number; beats: number }[];
  /** What of the sample it plays: beats of the sample's own count when warped, seconds when not. */
  loop?: { start: number; end: number; startRelative?: number; on?: boolean };
  /** Semitones and cents. */
  pitch?: number;
  fine?: number;
  /** As a factor. */
  volume?: number;
  disabled?: boolean;
  /** Lengths of fades that are not Live's default ones. */
  fadeIn?: number;
  fadeOut?: number;
  warpMode?: number;
  /** The sample's length in frames, at 48000 a second. */
  frames?: number;
  sample?: MadeUpSample;
  /** Extra XML inside the clip. */
  extra?: string;
}

let nextId = 0;

export function audioClip(clip: MadeUpAudioClip = {}): string {
  const start = clip.start ?? 0;
  const sample = clip.sample;
  const fileRef = sample
    ? `<FileRef><RelativePathType Value="${sample.type ?? 3}"/><RelativePath Value="${x(sample.relative ?? '')}"/><Path Value="${x(sample.absolute ?? '')}"/><Type Value="1"/><LivePackName Value=""/>${sample.extra ?? ''}</FileRef>`
    : '';
  const list = clip.markerList ?? Array.from({ length: clip.markers ?? 0 }, (_, i) => ({ seconds: i, beats: i * 2 }));
  const markers = list.map((marker, i) => `<WarpMarker Id="${i}" SecTime="${marker.seconds}" BeatTime="${marker.beats}"/>`).join('');
  const loop = clip.loop
    ? `<LoopStart Value="${clip.loop.start}"/><LoopEnd Value="${clip.loop.end}"/><StartRelative Value="${clip.loop.startRelative ?? 0}"/><LoopOn Value="${clip.loop.on ?? false}"/><OutMarker Value="${clip.loop.end}"/><HiddenLoopStart Value="0"/><HiddenLoopEnd Value="4"/>`
    : '<LoopStart Value="0"/><LoopOn Value="false"/>';
  const fades = `<Fades><FadeInLength Value="${clip.fadeIn ?? 0}"/><FadeOutLength Value="${clip.fadeOut ?? 0}"/><ClipFadesAreInitialized Value="true"/><CrossfadeInState Value="0"/><FadeInCurveSkew Value="0"/><FadeInCurveSlope Value="0"/><FadeOutCurveSkew Value="0"/><FadeOutCurveSlope Value="0"/><IsDefaultFadeIn Value="${clip.fadeIn === undefined}"/><IsDefaultFadeOut Value="${clip.fadeOut === undefined}"/></Fades>`;
  return `<AudioClip Id="${nextId++}" Time="${start}">
    <LomId Value="0"/><CurrentStart Value="${start}"/><CurrentEnd Value="${clip.end ?? start + 4}"/>
    <Loop>${loop}</Loop>
    <Name Value="${x(clip.name ?? 'made-up clip')}"/><Color Value="3"/><Disabled Value="${clip.disabled ?? false}"/>
    <IsWarped Value="${clip.warped ?? false}"/>
    <ScaleInformation><Root Value="0"/><Name Value="not the clip's name"/></ScaleInformation>
    <SampleRef>${fileRef}<LastModDate Value="0"/>${clip.frames === undefined ? '' : `<DefaultDuration Value="${clip.frames}"/>`}<DefaultSampleRate Value="48000"/></SampleRef>
    <WarpMarkers>${markers}</WarpMarkers>
    <WarpMode Value="${clip.warpMode ?? 0}"/><Fade Value="true"/>${fades}
    <PitchCoarse Value="${clip.pitch ?? 0}"/><PitchFine Value="${clip.fine ?? 0}"/><SampleVolume Value="${clip.volume ?? 1}"/>${clip.extra ?? ''}
  </AudioClip>`;
}

export function midiClip(start = 0): string {
  return `<MidiClip Id="${nextId++}" Time="${start}"><CurrentStart Value="${start}"/><CurrentEnd Value="${start + 4}"/><Name Value="made-up notes"/><Notes><KeyTracks/></Notes></MidiClip>`;
}

/** One of Ableton's own devices, by element name. */
export function device(element: string, inner = ''): string {
  return `<${element} Id="${nextId++}"><On><Manual Value="true"/></On>${inner}</${element}>`;
}

/** A rack that holds the given devices in one chain. */
export function rack(element: string, devices: string[]): string {
  const stem = element.replace('GroupDevice', '');
  const chain = stem === 'AudioEffect' ? 'AudioToAudioDeviceChain' : 'MidiToAudioDeviceChain';
  return device(element, `<Branches><${stem}Branch Id="0"><DeviceChain><${chain} Id="0"><Devices>${devices.join('')}</Devices></${chain}></DeviceChain></${stem}Branch></Branches>`);
}

/** A third-party plugin. `info` is Vst3PluginInfo, VstPluginInfo or AuPluginInfo. */
export function plugin(info: string, name: string): string {
  const nameElement = info === 'VstPluginInfo' ? 'PlugName' : 'Name';
  const element = info === 'AuPluginInfo' ? 'AuPluginDevice' : 'PluginDevice';
  return device(element, `<PluginDesc><${info} Id="0"><Preset><MadeUpPreset Id="0"><Name Value="not the plugin's name"/></MadeUpPreset></Preset><${nameElement} Value="${x(name)}"/><Uid/></${info}></PluginDesc>`);
}

export interface MadeUpTrack {
  element?: string;
  id?: number;
  name?: string;
  /** Used only when the effective name is left out. */
  userName?: string;
  color?: number;
  groupId?: number;
  frozen?: boolean;
  /** Clips, as XML. */
  arrangement?: string[];
  /** One entry per clip slot. An empty string is an empty slot. */
  session?: string[];
  lanes?: { name: string; clips: string[] }[];
  /** Clips Live rendered when the track was frozen. The reader must not count them. */
  frozenClips?: string[];
  devices?: string[];
  /** Extra XML inside the track element. */
  extra?: string;
  /** XML for the inside of DeviceChain/Mixer. */
  mixer?: string;
  /** The track's own strip of the mixer. The volume and the sends are factors: 1 is 0 dB. */
  volume?: number;
  pan?: number;
  /** False: the track is switched off. */
  on?: boolean;
  /** One level for each return track, in their order. */
  sends?: number[];
  /** The values of an envelope on the track's volume, in order. */
  volumeAutomation?: number[];
  /** XML for the inside of AutomationEnvelopes/Envelopes. */
  envelopes?: string;
}

export function track(t: MadeUpTrack = {}): string {
  const element = t.element ?? 'AudioTrack';
  const id = element === 'MasterTrack' || element === 'MainTrack' ? '' : ` Id="${t.id ?? nextId++}"`;
  const name = t.name === undefined && t.userName !== undefined ? '' : `<EffectiveName Value="${x(t.name ?? 'made-up track')}"/>`;
  const lanes = (t.lanes ?? []).map((lane, i) => `<TakeLane Id="${i}"><Height Value="17"/><ClipAutomation><Events>${lane.clips.join('')}</Events></ClipAutomation><Name Value="${x(lane.name)}"/></TakeLane>`).join('');
  const slots = (t.session ?? []).map((clip, i) => `<ClipSlot Id="${i}"><LomId Value="0"/><ClipSlot><Value>${clip}</Value></ClipSlot><HasStop Value="true"/></ClipSlot>`).join('');
  const arranger = element === 'MidiTrack' ? 'ClipTimeable' : 'Sample';
  const volumeTarget = 5000 + nextId++;
  const sends = (t.sends ?? []).map((level, i) => `<TrackSendHolder Id="${i}"><Send><LomId Value="0"/><Manual Value="${level}"/><AutomationTarget Id="${6000 + nextId++}"/></Send><Active Value="true"/></TrackSendHolder>`).join('');
  const strip = `<Sends>${sends}</Sends><Speaker><LomId Value="0"/><Manual Value="${t.on ?? true}"/><AutomationTarget Id="${6000 + nextId++}"/></Speaker><Pan><LomId Value="0"/><Manual Value="${t.pan ?? 0}"/><AutomationTarget Id="${6000 + nextId++}"/></Pan>`;
  const automation = t.volumeAutomation
    ? `<AutomationEnvelope Id="0"><EnvelopeTarget><PointeeId Value="${volumeTarget}"/></EnvelopeTarget><Automation><Events>${t.volumeAutomation.map((value, i) => `<FloatEvent Id="${i}" Time="${i === 0 ? -63072000 : i * 4}" Value="${value}"/>`).join('')}</Events></Automation></AutomationEnvelope>`
    : '';
  return `<${element}${id}>
    <LomId Value="0"/>
    <Name>${name}<UserName Value="${x(t.userName ?? '')}"/><Annotation Value=""/></Name>
    <Color Value="${t.color ?? 5}"/>
    <AutomationEnvelopes><Envelopes>${automation}${t.envelopes ?? ''}</Envelopes></AutomationEnvelopes>
    <TrackGroupId Value="${t.groupId ?? -1}"/>
    <TakeLanes><TakeLanes>${lanes}</TakeLanes><AreTakeLanesFolded Value="true"/></TakeLanes>
    <Freeze Value="${t.frozen ?? false}"/>${t.extra ?? ''}
    <DeviceChain>
      <Mixer>${strip}<Volume><LomId Value="0"/><Manual Value="${t.volume ?? 1}"/><AutomationTarget Id="${volumeTarget}"/></Volume>${t.mixer ?? ''}</Mixer>
      <MainSequencer><ClipSlotList>${slots}</ClipSlotList><${arranger}><ArrangerAutomation><Events>${(t.arrangement ?? []).join('')}</Events></ArrangerAutomation></${arranger}></MainSequencer>
      <FreezeSequencer><ClipSlotList/><Sample><ArrangerAutomation><Events>${(t.frozenClips ?? []).join('')}</Events></ArrangerAutomation></Sample></FreezeSequencer>
      <DeviceChain><Devices>${(t.devices ?? []).join('')}</Devices><SignalModulations/></DeviceChain>
    </DeviceChain>
  </${element}>`;
}

export interface MadeUpMainTrack {
  /** MasterTrack as Live 11 writes it, or MainTrack as Live 12 does. */
  element?: 'MasterTrack' | 'MainTrack';
  name?: string;
  tempo?: number;
  /** The values of the tempo automation, in order. One value means no tempo change. */
  tempoPoints?: number[];
  /** The time signature as Live stores it. 201 is 4/4. */
  signature?: number;
  signaturePoints?: number[];
  /** Or the tempo automation with its places, in beats. */
  tempoEvents?: { time: number; value: number }[];
  /** The main track's volume, as a factor. */
  volume?: number;
  devices?: string[];
}

export function mainTrack(m: MadeUpMainTrack = {}): string {
  const tempo = m.tempo ?? 120;
  const signature = m.signature ?? 201;
  const events = (kind: string, values: number[]): string => values.map((value, i) => `<${kind} Id="${i}" Time="${i === 0 ? -63072000 : i * 16}" Value="${value}"/>`).join('');
  const envelope = (target: number, inner: string): string => `<AutomationEnvelope Id="${target}"><EnvelopeTarget><PointeeId Value="${target}"/></EnvelopeTarget><Automation><Events>${inner}</Events><AutomationTransformViewState/></Automation></AutomationEnvelope>`;
  const element = m.element ?? 'MasterTrack';
  return track({
    element, name: m.name ?? (element === 'MainTrack' ? 'Main' : 'Master'), color: 1, ...(m.devices ? { devices: m.devices } : {}), ...(m.volume === undefined ? {} : { volume: m.volume }),
    // 177 points at something that is neither the tempo nor the time signature.
    envelopes: envelope(110, events('EnumEvent', m.signaturePoints ?? [signature])) + envelope(108, m.tempoEvents ? m.tempoEvents.map((event, i) => `<FloatEvent Id="${i}" Time="${event.time}" Value="${event.value}"/>`).join('') : events('FloatEvent', m.tempoPoints ?? [tempo])) + envelope(177, events('FloatEvent', [0, 1])),
    mixer: `<Tempo><LomId Value="0"/><Manual Value="${tempo}"/><AutomationTarget Id="108"/><ModulationTarget Id="109"/></Tempo><TimeSignature><Manual Value="${signature}"/><AutomationTarget Id="110"/></TimeSignature>`,
  });
}

export interface MadeUpSet {
  /** The root element's attributes, as text. Default: a Set from Live 11.3. */
  root?: string;
  tracks?: string[];
  /** Default: a main track at 120 BPM in 4/4. Give an empty string for none. */
  main?: string;
  locators?: { name: string; time: number }[];
  /** Extra XML inside LiveSet. */
  extra?: string;
  /** Text put before the root element, after the XML declaration. */
  before?: string;
  /** The XML declaration. */
  declaration?: string;
}

export const LIVE_11 = 'MajorVersion="5" MinorVersion="11.0_11300" SchemaChangeCount="3" Creator="Ableton Live 11.3.4" Revision="made-up"';
export const LIVE_12 = 'MajorVersion="5" MinorVersion="12.0_12300" SchemaChangeCount="1" Creator="Ableton Live 12.3.0" Revision="made-up"';

export function liveSet(set: MadeUpSet = {}): string {
  const locators = (set.locators ?? []).map((locator, i) => `<Locator Id="${i}"><LomId Value="0"/><Time Value="${locator.time}"/><Name Value="${x(locator.name)}"/><Annotation Value=""/><IsSongStart Value="false"/></Locator>`).join('');
  return `${set.declaration ?? '<?xml version="1.0" encoding="UTF-8"?>'}
${set.before ?? ''}<Ableton ${set.root ?? LIVE_11}>
  <LiveSet>
    <NextPointeeId Value="1000"/><OverwriteProtectionNumber Value="1"/><LomId Value="0"/>
    <Tracks>${(set.tracks ?? []).join('')}</Tracks>
    ${set.main ?? mainTrack()}
    <PreHearTrack><Name><EffectiveName Value="not a track of the Set"/></Name><DeviceChain><DeviceChain><Devices/></DeviceChain></DeviceChain></PreHearTrack>
    <Scenes><Scene Id="0"><Name Value=""/><Tempo Value="120"/></Scene></Scenes>
    <Transport><LoopOn Value="false"/></Transport>
    <Locators><Locators>${locators}</Locators></Locators>${set.extra ?? ''}
    <ViewStates/>
  </LiveSet>
</Ableton>
`;
}

/** A project folder in the system's temporary folder. Holds the Sets and samples a test writes. */
export class MadeUpProject {
  readonly folder: string;

  private constructor(folder: string) {
    this.folder = folder;
  }

  static async create(): Promise<MadeUpProject> {
    return new MadeUpProject(await mkdtemp(join(tmpdir(), 'groovekeeper-made-up-')));
  }

  /** Writes the bytes as they are. */
  async write(name: string, bytes: Uint8Array | string): Promise<string> {
    const path = join(this.folder, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    return path;
  }

  /** Gzips the XML and writes it as a Set. */
  async writeSet(name: string, xml: string): Promise<string> {
    return this.write(name, gzipSync(xml));
  }

  /** Writes a few bytes that stand for a sample. The reader only asks whether the file is there. */
  async writeSample(name: string): Promise<string> {
    return this.write(name, 'not audio');
  }

  async remove(): Promise<void> {
    await rm(this.folder, { recursive: true, force: true });
  }
}
