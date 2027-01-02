// Beats and seconds through a project's tempo map, and where a clip's audio falls on the timeline, stretched or
// not. The same sums as the engine's (engine/src/project_commands.cpp, Timeline and ClipTime), so that a waveform
// is drawn where the engine plays it.
import type { Clip, TempoPoint } from './generated.ts';

/** Beats (quarter notes from the start) and seconds, both ways. The tempo steps at each point of the map. */
export class Tempo {
  private readonly points: Array<{ beat: number; bpm: number; seconds: number }> = [];

  constructor(map: readonly TempoPoint[]) {
    let seconds = 0;
    for (const [i, point] of map.entries()) {
      const before = map[i - 1];
      if (before) seconds += ((point.beat - before.beat) * 60) / before.bpm;
      this.points.push({ beat: point.beat, bpm: point.bpm, seconds });
    }
    if (this.points.length === 0) this.points.push({ beat: 0, bpm: 120, seconds: 0 });
  }

  secondsAt(beats: number): number {
    let at = this.points[0]!;
    for (const point of this.points) if (point.beat <= beats) at = point;
    return at.seconds + ((beats - at.beat) * 60) / at.bpm;
  }

  beatsAt(seconds: number): number {
    let at = this.points[0]!;
    for (const point of this.points) if (point.seconds <= seconds) at = point;
    return at.beat + ((seconds - at.seconds) * at.bpm) / 60;
  }
}

/** Where a clip lies on the timeline, and which second of its file sounds at a beat. */
export interface ClipSpan {
  fromBeat: number;
  toBeat: number;
  /**
   * The second of the file that is heard at this beat of the timeline. Outside the clip it goes on as inside.
   * A reversed clip plays its piece from the end: a later beat is then an earlier second.
   */
  sourceAt(beat: number): number;
}

/**
 * A reversed clip plays what it would play the right way round, from its end to its start: at each moment what
 * would be heard as long before its end as that moment is after its start. It is turned round in time, as the engine
 * does it (engine/src/host.cpp, the stretch job of a reversed clip), which with uneven markers or a change of tempo
 * inside the clip is not the same as turning its piece of the file round.
 */
const turned = (clip: Clip, span: ClipSpan, tempo: Tempo): ClipSpan => {
  if (!clip.reversed) return span;
  const ends = tempo.secondsAt(span.fromBeat) + tempo.secondsAt(span.toBeat);
  return { ...span, sourceAt: (beat) => span.sourceAt(tempo.beatsAt(ends - tempo.secondsAt(beat))) };
};

/**
 * Without a stretch a second of the file is a second on the timeline. With a time ratio it is that many seconds.
 * With markers the file's seconds are tied to beats of the audio, and those are beats of the timeline.
 */
export function clipSpan(clip: Clip, tempo: Tempo): ClipSpan {
  const start = tempo.secondsAt(clip.startBeats);
  const end = clip.offsetSeconds + clip.lengthSeconds;
  const markers = clip.stretch?.markers;

  if (markers && markers.length >= 2) {
    // The two markers a place lies between: the nearest two when it lies outside them all
    const audioBeatAt = (seconds: number): number => {
      let i = 1;
      while (i + 1 < markers.length && markers[i]!.seconds < seconds) i++;
      const a = markers[i - 1]!;
      const b = markers[i]!;
      return a.beats + ((seconds - a.seconds) * (b.beats - a.beats)) / (b.seconds - a.seconds);
    };
    const sourceAtAudioBeat = (beat: number): number => {
      let i = 1;
      while (i + 1 < markers.length && markers[i]!.beats < beat) i++;
      const a = markers[i - 1]!;
      const b = markers[i]!;
      return a.seconds + ((beat - a.beats) * (b.seconds - a.seconds)) / (b.beats - a.beats);
    };
    const beatAtOffset = audioBeatAt(clip.offsetSeconds);
    return turned(clip, {
      fromBeat: clip.startBeats,
      toBeat: clip.startBeats + audioBeatAt(end) - beatAtOffset,
      sourceAt: (beat) => sourceAtAudioBeat(beat - clip.startBeats + beatAtOffset),
    }, tempo);
  }

  const ratio = clip.stretch?.timeRatio ?? 1;
  return turned(clip, {
    fromBeat: clip.startBeats,
    toBeat: tempo.beatsAt(start + clip.lengthSeconds * ratio),
    sourceAt: (beat) => clip.offsetSeconds + (tempo.secondsAt(beat) - start) / ratio,
  }, tempo);
}
