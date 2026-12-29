// The check of M4 as a script: a list of commands that builds a mix of a made-up song, each with the reason its
// sender gives, as the AI will send them once it is in the app. Nothing here runs anything: it is the list, with
// what a person at the window does on the way (plays, picks a track). mix.test.ts sends it and watches the window.
//
// Every id is given by the script, so the list can be read from top to bottom without knowing what the engine
// answered. Only the master's id comes from the project, and the audio is in the project before the script starts:
// bringing a file in names a place on the disk, which no command from outside the app may do.
import type { Commands } from '../../../packages/protocol/src/index.ts';

export const SONG = { name: 'Tin Roof', bpm: 96, bars: 20 } as const;

/** An id of the script's own: the kind, and a name filled up to twelve characters. */
export const id = (kind: 'ast' | 'trk' | 'plg' | 'clp' | 'sec', name: string): string => `${kind}_${name.toLowerCase().replace(/[^0-9a-z]/g, '').padEnd(12, '0').slice(0, 12)}`;

/** The recordings of the made-up song: tones, each as many bars long as its part is, at its own pitch. */
export const RECORDINGS = [
  { name: 'kick', bars: 4, hz: 55 },
  { name: 'snare', bars: 4, hz: 185 },
  { name: 'bass', bars: 8, hz: 73 },
  { name: 'guitar', bars: 8, hz: 196 },
  { name: 'keys', bars: 4, hz: 262 },
  { name: 'vocal', bars: 4, hz: 330 },
] as const;

export type Step =
  /** A command, sent as the AI sends one. */
  | { command: keyof Commands; params: Record<string, unknown>; reason: string }
  /** What a person at the window does: starts the song at a bar, stops it, or clicks a track's name. */
  | { window: 'play'; bar: number }
  | { window: 'stop' }
  | { window: 'pick'; track: string };

const batch = (commands: Array<{ command: string; params: Record<string, unknown> }>, reason: string): Step => ({ command: 'batch.apply', params: { commands }, reason });

/** A track and, in one step after it, its clips: the recording, at each of the bars. */
function track(name: string, recording: string, bars: number[]): Step[] {
  const trackId = id('trk', name);
  return [
    { command: 'track.create', params: { kind: 'audio', name, id: trackId }, reason: `A track for the ${recording}.` },
    batch(bars.map((bar) => ({ command: 'clip.add', params: { trackId, assetId: id('ast', recording), at: { bar }, id: id('clp', `${recording}${bar}`) } })), `The ${recording} where it plays: ${bars.length === 1 ? `bar ${bars[0]}` : `bars ${bars.slice(0, -1).join(', ')} and ${bars.at(-1)}`}.`),
  ];
}

/** The script. `master` is the id of the project's master track. */
export function mixScript(master: string): Step[] {
  const t = (name: string): string => id('trk', name);
  const p = (name: string): string => id('plg', name);
  return [
    // The song's shape
    { command: 'section.create', params: { name: 'Intro', startBar: 1, lengthBars: 4, id: id('sec', 'intro') }, reason: 'The song starts with four bars of drums and keys.' },
    { command: 'section.create', params: { name: 'Verse', startBar: 5, lengthBars: 8, id: id('sec', 'verse') }, reason: 'The voice comes in at bar 5.' },
    { command: 'section.create', params: { name: 'Chorus', startBar: 13, lengthBars: 8, id: id('sec', 'chorus') }, reason: 'The last eight bars are the chorus.' },

    // Tracks appear, clips land
    ...track('Kick', 'kick', [1, 5, 9, 13, 17]),
    ...track('Snare', 'snare', [5, 9, 13, 17]),
    ...track('Bass', 'bass', [5, 13]),
    ...track('Guitar', 'guitar', [5, 13]),
    ...track('Keys', 'keys', [1, 9, 17]),
    ...track('Lead vocal', 'vocal', [5, 9, 13, 17]),

    // Buses and a room
    { command: 'track.create', params: { kind: 'bus', name: 'Drums', id: t('Drums') }, reason: 'Kick and snare are treated as one kit.' },
    batch([{ command: 'track.routeTo', params: { trackId: t('Kick'), outputTrackId: t('Drums') } }, { command: 'track.routeTo', params: { trackId: t('Snare'), outputTrackId: t('Drums') } }], 'Kick and snare go through the drum bus.'),
    { command: 'track.create', params: { kind: 'return', name: 'Room', id: t('Room') }, reason: 'One small room for everything that needs air.' },
    { command: 'plugin.insert', params: { trackId: t('Room'), type: 'reverb', parameters: { decaySeconds: 1.1 }, id: p('roomreverb') }, reason: 'A short room: the brief asks for dry and close.' },

    // From here on the song plays while it is mixed
    { window: 'play', bar: 5 },
    batch(
      [['Kick', -6], ['Snare', -8], ['Bass', -7.5], ['Guitar', -11], ['Keys', -13], ['Lead vocal', -5]].map(([name, volumeDb]) => ({ command: 'track.setVolume', params: { trackId: t(name as string), volumeDb } })),
      'A first balance: drums and bass as the floor, the voice on top.',
    ),
    batch([{ command: 'track.setPan', params: { trackId: t('Guitar'), pan: -0.35 } }, { command: 'track.setPan', params: { trackId: t('Keys'), pan: 0.3 } }], 'Guitar to the left and keys to the right, so the middle is the voice\u2019s.'),

    // The voice: watched in the detail panel
    { window: 'pick', track: 'Lead vocal' },
    { command: 'plugin.insert', params: { trackId: t('Lead vocal'), type: 'eq', parameters: { 'highPass.on': true, 'highPass.frequencyHz': 90 }, id: p('vocaleq') }, reason: 'Nothing of the voice is below 90 Hz. What is there is rumble.' },
    { command: 'plugin.setParameters', params: { pluginId: p('vocaleq'), parameters: { 'band4.on': true, 'band4.frequencyHz': 3100, 'band4.gainDb': -3, 'band4.q': 1.4 } }, reason: 'A cut at 3.1 kHz, where the voice is hard.' },
    { command: 'plugin.setParameters', params: { pluginId: p('vocaleq'), parameters: { 'band7.on': true, 'band7.shape': 'highShelf', 'band7.frequencyHz': 9000, 'band7.gainDb': 2 } }, reason: 'A little air on top.' },
    { command: 'plugin.insert', params: { trackId: t('Lead vocal'), type: 'compressor', parameters: { thresholdDb: -18, ratio: 3, attackMs: 20 }, id: p('vocalcomp') }, reason: 'The loud words come down to the quiet ones.' },
    batch([{ command: 'track.setSend', params: { trackId: t('Lead vocal'), toTrackId: t('Room'), levelDb: -14 } }, { command: 'track.setSend', params: { trackId: t('Snare'), toTrackId: t('Room'), levelDb: -18 } }], 'Voice and snare share the room.'),
    { command: 'automation.setPoints', params: { trackId: t('Lead vocal'), target: { kind: 'volume' }, points: [{ beat: 0, value: -5 }, { beat: 46, value: -5 }, { beat: 48, value: -3 }] }, reason: 'The voice comes up 2 dB for the chorus.' },

    // The low end and the kit
    { window: 'pick', track: 'Bass' },
    { command: 'plugin.insert', params: { trackId: t('Bass'), type: 'eq', parameters: { 'band2.on': true, 'band2.frequencyHz': 250, 'band2.gainDb': -2.5, 'band2.q': 1 }, id: p('basseq') }, reason: 'Less of the bass at 250 Hz, where it covers the guitar.' },
    { window: 'pick', track: 'Drums' },
    { command: 'plugin.insert', params: { trackId: t('Drums'), type: 'busCompressor', parameters: { thresholdDb: -14, ratio: 2 }, id: p('drumscomp') }, reason: 'Kick and snare held together, gently.' },

    // The whole mix
    { window: 'pick', track: 'Master' },
    { command: 'plugin.insert', params: { trackId: master, type: 'limiter', parameters: { ceilingDb: -1 }, id: p('limiter') }, reason: 'A ceiling at \u22121 dB, so that nothing clips.' },
    { command: 'history.checkpoint', params: { name: 'First mix' }, reason: 'A point to come back to.' },
    { window: 'pick', track: 'Lead vocal' },
    { window: 'stop' },
  ];
}
