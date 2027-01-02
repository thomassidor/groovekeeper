// The tempo the recordings were made at, against the tempo the project is at.
//
// A clip with warp markers says how fast its own audio runs: so many beats to a second of its file. Where nearly all
// of a project's audio says the same tempo, and the project is at another, the project's tempo is not the music's:
// a Set saved at the tempo of its template while the music came from gear with a clock of its own. Every such clip
// then plays too slowly or too fast, and the bars of the project are not the bars of the music.
//
// A single loop at another tempo is what warping is for, and says nothing: only all of them together do.
import type { Project } from '../../protocol/src/index.ts';
import { isFlair } from './moments.ts';

/** How much of the audio, by its length, has to say the same tempo. */
export const tempoAgreement = 0.9;
/** How near to each other two tempos are "the same": half a percent. */
const sameWithin = 0.005;
/** How far off the project has to be before it is worth changing: 3%. */
export const tempoOff = 0.03;
/** Less audio than this says nothing, in seconds. */
const leastSeconds = 10;

export interface RecordedTempo {
  /** What the recordings say, to a hundredth. */
  bpm: number;
  /** What the project is at. */
  projectBpm: number;
  /** How fast the recordings play at the project's tempo: 1 is as recorded, 0.5 half as fast. */
  speed: number;
  /** How much of the audio, by length, says that tempo: from 0 to 1. */
  share: number;
}

/**
 * The tempo of the recordings where it is clear and the project is clearly at another, or why there is none to set.
 */
export function recordedTempo(project: Pick<Project, 'tempoMap' | 'tracks'>): { tempo: RecordedTempo | null; why: string } {
  const none = (why: string): { tempo: null; why: string } => ({ tempo: null, why });
  if (project.tempoMap.length !== 1) return none('The tempo of the project changes along the way: it is left as it is.');
  const projectBpm = project.tempoMap[0]!.bpm;
  const said: Array<{ bpm: number; seconds: number }> = [];
  let all = 0;
  for (const track of project.tracks) {
    if (track.kind !== 'audio' || isFlair(track)) continue;
    for (const clip of track.clips) {
      all += clip.lengthSeconds;
      const markers = clip.stretch?.markers;
      if (!markers || markers.length < 2) continue;
      const first = markers[0]!;
      const last = markers[markers.length - 1]!;
      if (!(last.seconds > first.seconds) || !(last.beats > first.beats)) continue;
      said.push({ bpm: (60 * (last.beats - first.beats)) / (last.seconds - first.seconds), seconds: clip.lengthSeconds });
    }
  }
  if (all < leastSeconds || !said.length) return none('The clips of the project do not say what tempo they were recorded at: none of them has warp markers.');
  // The tempo in the middle, by length of audio
  said.sort((a, b) => a.bpm - b.bpm);
  const half = said.reduce((sum, one) => sum + one.seconds, 0) / 2;
  let passed = 0;
  let middle = said[said.length - 1]!.bpm;
  for (const one of said) {
    passed += one.seconds;
    if (passed >= half) {
      middle = one.bpm;
      break;
    }
  }
  const share = said.filter((one) => Math.abs(one.bpm / middle - 1) <= sameWithin).reduce((sum, one) => sum + one.seconds, 0) / all;
  if (share < tempoAgreement) return none(`The recordings do not agree on one tempo: only ${Math.round(share * 100)}% of the audio is at ${two(middle)} bpm. The tempo is left as it is.`);
  const bpm = Math.round(Math.min(999, Math.max(20, middle)) * 100) / 100;
  if (Math.abs(projectBpm / bpm - 1) < tempoOff) return none(`The project is at the tempo of its recordings (${two(projectBpm)} bpm; they say ${two(bpm)}).`);
  return { tempo: { bpm, projectBpm, speed: projectBpm / bpm, share }, why: '' };
}

const two = (value: number): string => String(Math.round(value * 100) / 100);

/** The disagreement in a sentence, for the one who reads the project. */
export function tempoWords(tempo: RecordedTempo): string {
  const speed = tempo.speed < 1 ? `slowed to ${two(tempo.speed)} of their speed` : `sped up to ${two(tempo.speed)} times their speed`;
  return `The recordings were made at ${two(tempo.bpm)} bpm (their warp markers say so, for ${Math.round(tempo.share * 100)}% of the audio), and the project is at ${two(tempo.projectBpm)}: they play ${speed}, and the project's bars are not the music's bars.`;
}
