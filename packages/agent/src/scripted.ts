// A scripted "model" that works by the book, for trying the whole way through without a login: it measures, makes
// the one obvious move of each stage, and finishes. It is no mixer. It stands where Claude would, so that the
// evaluation and the app can be run end to end with nothing sent anywhere.
import type { FakeScript } from 'keeperkit/llm';
import type { Project } from '../../protocol/src/generated.ts';
import { beatsPerBar, secondsAt } from './say.ts';
import type { MasterTarget, Stage } from './stages.ts';

export interface PlannedCall {
  name: string;
  input: Record<string, unknown>;
}

/**
 * An arrangement by the book, from what the project holds: four sections of equal length, fewer parts in the first
 * and the last, and in each section another variant of a part than in the one before. As the edits a model would
 * send. It knows nothing of music: it shows that a song can be built from parts and variants, start to end.
 */
export function arrangePlan(project: Project): PlannedCall[] {
  const parts = project.parts.map((part) => ({ part, track: project.tracks.find((track) => track.partId === part.id) })).filter((one) => one.track && !one.track.locked && one.part.variants.length > 0);
  if (!parts.length) return [];
  const per = beatsPerBar(project);
  const barSeconds = secondsAt(project, per);
  // As long as the shortest recording allows, in whole bars, and eight bars at most
  const shortest = Math.min(...parts.flatMap((one) => one.part.variants.map((variant) => variant.lengthSeconds)));
  const bars = Math.max(1, Math.min(8, Math.floor(shortest / barSeconds + 1e-6)));
  const names = ['Intro', 'Verse', 'Chorus', 'Outro'];
  const half = Math.max(1, Math.ceil(parts.length / 2));
  const playing = [parts.slice(0, half), parts.slice(0, Math.max(half, parts.length - 1)), parts, parts.slice(0, half)];
  const id = (kind: string, n: number): string => `${kind}_plan${String(n).padStart(8, '0')}`;
  const problems = { measure: 'problems', of: 'mix', direction: 'down' };
  const calls: PlannedCall[] = [];

  // The first step clears the timeline and fills the first section at once: a song with nothing in it cannot be
  // measured, and a step whose goal cannot be measured is taken back
  const clear = [
    ...project.sections.map((section) => ({ command: 'section.delete', params: { sectionId: section.id } })),
    ...names.map((name, index) => ({ command: 'section.create', params: { name, startBar: 1 + index * bars, lengthBars: bars, id: id('sec', index) } })),
    ...parts.flatMap((one) => one.track!.clips.map((clip) => ({ command: 'clip.delete', params: { clipId: clip.id } }))),
  ];
  let clips = 0;
  names.forEach((name, index) => {
    const commands = playing[index]!.flatMap((one, n) => {
      const variant = one.part.variants[(index + n) % one.part.variants.length]!;
      const clipId = id('clp', clips++);
      return [
        { command: 'section.choose', params: { sectionId: id('sec', index), partId: one.part.id, variantId: variant.id } },
        { command: 'clip.add', params: { trackId: one.track!.id, assetId: variant.assetId, at: { bar: 1 + index * bars }, offsetSeconds: variant.offsetSeconds, lengthSeconds: Math.min(variant.lengthSeconds, bars * barSeconds), id: clipId } },
        { command: 'clip.setFades', params: { clipId, fadeInSeconds: 0.01, fadeOutSeconds: 0.01 } },
      ];
    });
    const who = `${name}: ${playing[index]!.map((one) => one.part.name).join(', ')}, each with the variant chosen for it, and a short fade at both ends.`;
    calls.push({
      name: 'edit_sections',
      input:
        index === 0
          ? { reason: `The song gets its four sections, and what the import laid down makes way. ${who}`, goal: problems, commands: [...clear, ...commands] }
          : { reason: who, goal: { measure: 'integrated_lufs', of: 'mix', section_id: id('sec', index), direction: 'up' }, commands },
    });
  });
  return calls;
}

type Step = ReturnType<Extract<FakeScript, (...args: never[]) => unknown>>;
const call = (name: string, input: Record<string, unknown>, text?: string): Step => ({ ...(text ? { text } : {}), calls: [{ name, input }] });
const finish = (summary: string, ear: string): Step => call('finish_stage', { summary, needs_ear: [ear] });

/**
 * What the scripted model does in a stage. `lead`: the track that is to be heard in front, and `master` the master
 * track, by their ids.
 */
export function byTheBook(stage: Stage, target: MasterTarget, ids: { lead: string | null; master: string; faders?: Array<{ trackId: string; volumeDb: number }>; arrange?: PlannedCall[] }): FakeScript {
  if (stage === 'arrange' && ids.arrange?.length) {
    let at = 0;
    let tried = false;
    return ({ results }) => {
      const last = results.at(-1);
      if (at < ids.arrange!.length) return { calls: [ids.arrange![at++]!] };
      const summary = 'Four sections: an intro and an outro with fewer parts, a verse, and a chorus where everything plays. Each part changes its variant from section to section.';
      // A finish that was sent back is sent again with what could not be reached
      if (tried && last?.isError) return call('finish_stage', { summary, needs_ear: ['Whether the sections follow each other well.'], unfinished: last.text.slice(0, 300) });
      tried = true;
      return finish(summary, 'Whether the sections follow each other well, and whether the joins are clean.');
    };
  }
  if (stage === 'prepare' || stage === 'arrange') {
    return ({ results }) => {
      const last = results.at(-1);
      if (!last) return call('measure', { what: 'mix' }, 'Measuring the mix first.');
      // Gain staging: if the mix peaks over -6 dBTP, every track comes down by as much as it is over
      const peak = last?.name === 'measure' ? Number(/true peak (-?[\d.]+) dBTP/i.exec(last.text)?.[1] ?? Number.NaN) : Number.NaN;
      if (stage === 'prepare' && peak > -6 && ids.faders?.length) {
        const down = Math.ceil((peak + 6) * 10) / 10;
        return call('edit_mix', {
          reason: `Every track comes down ${down.toFixed(1)} dB, so that the mix has room.`,
          goal: { measure: 'true_peak_db', of: 'mix', direction: 'down' },
          commands: ids.faders.map((one) => ({ command: 'track.setVolume', params: { trackId: one.trackId, volumeDb: Math.round((one.volumeDb - down) * 10) / 10 } })),
        });
      }
      return finish(last?.name === 'edit_mix' ? 'Every track was turned down by the same amount, so that the mix has room for the master.' : 'Everything was measured. Nothing had to be put right.', 'Whether every recording is the take you meant.');
    };
  }
  if (stage === 'mix') {
    // What covers the lead most comes down 4 dB at a time, until the lead is covered less than half or four tries are made
    let by = '';
    let volumeDb = 0;
    let tries = 0;
    const lower = (): Step => {
      tries += 1;
      volumeDb = Math.round((volumeDb - 4) * 10) / 10;
      return call('edit_mix', { reason: 'What covers the lead most comes down 4 dB.', goal: { measure: 'masking', of: ids.lead, by, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId: by, volumeDb } }] });
    };
    return ({ results }) => {
      const last = results.at(-1);
      if (!last) return ids.lead ? call('measure', { what: 'masking' }) : finish('Nothing was changed: no track is named as the lead.', 'Whether the balance is what you want.');
      if (last?.name === 'measure') {
        by = new RegExp(`\\(${ids.lead}\\) by "[^"\\n]*" \\((trk_[0-9a-z]{12})\\)`).exec(last.text)?.[1] ?? '';
        const fader = ids.faders?.find((one) => one.trackId === by);
        if (!by || !fader) return finish('Nothing was changed: nothing covers the lead.', 'Whether the lead is clear enough.');
        // (Prepare may have moved every fader by the same amount: the fader is read as it stands)
        return call('get_track', { track_id: by });
      }
      if (last?.name === 'get_track') {
        volumeDb = Number(/(-?[\d.]+) dB/.exec(last.text)?.[1] ?? 0);
        return lower();
      }
      if (last?.name === 'edit_mix' && !last.isError && last.text.startsWith('Kept') && tries < 4 && Number(/(-?[\d.]+) after/.exec(last.text)?.[1] ?? 0) >= 0.5) return lower();
      return finish(`The track that covered the lead most was turned down, ${tries} times 4 dB at most.`, 'Whether the lead now sits in front.');
    };
  }
  let limiter = '';
  return ({ turn, results }) => {
    const last = results.at(-1);
    const limit = (gainDb: number, insert: boolean): Step =>
      call('edit_plugins', {
        reason: insert ? 'A limiter last on the master brings the mix to the target.' : 'The gain into the limiter is corrected to land on the target.',
        goal: { measure: 'integrated_lufs', of: 'mix', direction: 'to', target: target.lufs },
        commands: [insert ? { command: 'plugin.insert', params: { trackId: ids.master, type: 'limiter', parameters: { gainDb, ceilingDb: target.ceilingDb } } } : { command: 'plugin.setParameters', params: { pluginId: limiter, parameters: { gainDb } } }],
      });
    if (!last) return call('measure', { what: 'mix' }, 'Measuring the mix first.');
    if (last.name === 'measure') return limit(Math.round((target.lufs - Number(/integrated (-?[\d.]+) LUFS/.exec(last.text)?.[1] ?? target.lufs)) * 10) / 10, true);
    if (last.name === 'edit_plugins') {
      limiter = /New: plugin (plg_[0-9a-z]{12})/.exec(last.text)?.[1] ?? limiter;
      const after = Number(/(-?[\d.]+) after/.exec(last.text)?.[1] ?? target.lufs);
      if (limiter && Math.abs(after - target.lufs) > 0.3 && turn < 7) {
        const before = (last.input as { commands: Array<{ params: { parameters: { gainDb: number } } }> }).commands[0]!.params.parameters.gainDb;
        return limit(Math.round((before + target.lufs - after) * 10) / 10, false);
      }
    }
    return finish(`A limiter on the master brings the mix to ${target.lufs} LUFS with its ceiling at ${target.ceilingDb} dBTP.`, 'Whether the limiter can be heard working on the loudest notes.');
  };
}
