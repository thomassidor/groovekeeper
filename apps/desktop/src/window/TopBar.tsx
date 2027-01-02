// The top bar with what the engine has: the drawn bar from packages/design, the project, where playback stands
// and how loud it is from the store, and what each press asks of the engine.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { keepsInside, TopBar as Bar } from '../../../../packages/design/src/index.ts';
import { stagesFor } from './agent/words.ts';
import { loopFor, meterValue } from './transport.ts';
import { theStore, useStore } from './use-store.ts';
import { barBeat, beatsAt, duration, level, loudness, tempo, time, truePeak } from './words.ts';

const dash = '\u2013';

export function TopBar() {
  const project = useStore((view) => view.project);
  const transport = useStore((view) => view.transport);
  const meter = useStore((view) => view.meter);
  const peakDb = useStore((view) => view.peakDb);
  const mix = useStore((view) => view.measured.mix);
  const engineReady = useStore((view) => view.engine?.phase === 'ready');
  // The four stages are the AI's: where each stands
  const agent = useStore((view) => view.agent);
  const stages = useMemo(() => stagesFor(agent), [agent]);

  const playing = !!transport?.playing;
  const seconds = playing && meter ? meter.seconds : (transport?.seconds ?? 0);
  const length = transport?.lengthSeconds ?? 0;

  const can = engineReady && !!project && !!transport;
  const store = theStore();

  const play = (): void => void store.command('transport.play', seconds >= length - 0.005 ? { at: { seconds: 0 } } : {});
  // Stop, pressed where playback already stands, goes back to the start
  const stop = (): void => void (playing ? store.command('transport.stop') : store.command('transport.seek', { at: { seconds: 0 } }));
  // Loop: the section playback stands in, or the whole song. Pressed while a loop is on, it takes the loop away.
  const stretch = project && transport ? loopFor(project, transport, seconds) : null;
  const loop = (): void => void store.command('transport.setLoop', { loop: transport?.loop ? null : stretch });

  // Space plays and stops, wherever the pointer is, unless a part that takes keys of its own has the focus
  const toggle = useRef<() => void>(() => undefined);
  toggle.current = can && length > 0 ? (playing ? stop : play) : () => undefined;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== ' ' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      // The timeline takes the arrow keys, not Space: with the timeline in focus Space still plays
      // (nor a list of choices, which Space opens)
      // (nor the menu's own button, which Space opens)
      if (event.target instanceof Element && event.target.closest('input, textarea, select, button, [tabindex]:not(canvas)')) return;
      // A page that lies over the main window (the brief) has the keys while it is there
      if (theStore().get().briefing) return;
      event.preventDefault();
      toggle.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The bar leaves parts out where the window is too narrow for all of it beside the system's buttons
  const frame = useRef<HTMLElement>(null);
  useLayoutEffect(() => (frame.current ? keepsInside(frame.current) : undefined), []);

  const heard = playing && meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -100;
  const lufs = mix?.analysis.loudness.integratedLufs ?? null;
  const truePeakDb = mix?.analysis.peaks.trueDb ?? null;

  return (
    <Bar
      name={project ? project.name : 'Groovekeeper'}
      playing={playing}
      looping={!!transport?.loop}
      bar={project ? barBeat(beatsAt(project.tempoMap, seconds), project.timeSignature) : '1.1'}
      time={time(seconds)}
      length={duration(length)}
      tempo={project ? tempo(project.tempoMap[0]?.bpm ?? 120) : `${dash} bpm`}
      musicalKey={project ? (project.key ? `${project.key.tonic} ${project.key.mode}` : 'key not set') : 'no project'}
      level={meterValue(heard)}
      clipped={(peakDb !== null && peakDb >= 0) || (truePeakDb !== null && truePeakDb > 0)}
      // The whole mix as the engine last measured it. Until there is a true peak: the highest level since playback
      // started, which is at hand.
      loudness={lufs === null ? null : loudness(lufs)}
      peak={truePeakDb !== null ? truePeak(truePeakDb) : peakDb === null ? null : level(peakDb)}
      peakMeans={truePeakDb !== null ? 'The true peak of the whole mix' : 'The highest level since playback started'}
      stages={stages}
      working={!!agent?.running}
      onPlay={can && length > 0 ? play : undefined}
      onStop={can ? stop : undefined}
      onLoop={can && (transport?.loop || stretch) ? loop : undefined}
      // The meter moves with the level that is heard, not with the loudness that is measured
      meterLabel="Level"
      hints
      onSettings={() => store.act({ do: 'settings' })}
      onMenu={(at) => store.menu(at)}
      frame={frame}
    />
  );
}
