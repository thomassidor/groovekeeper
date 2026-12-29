# 5. Effects, automation and the watching view

Date: started 2026-12-29. Status: **open**, filled in step by step through M4. SPEC sections 4, 6, 9 and 10 say which effects there are, what a plugin is in the project and which commands there are. This file records the choices they leave open. Changing what SPEC itself says is the owner's call and is not done here.

## 1. An effect in the project

A track's `plugins` is a list of effects in the order the sound passes them:

```json
{ "id": "plg_…", "type": "eq", "bypass": false, "parameters": { "band3.gainDb": -2.5, … }, "state": null }
```

- `parameters` holds every parameter of the effect, also the ones nobody has set. A reader of the project never needs the defaults to know what is heard.
- `state` is what a third-party plugin keeps of itself. It is `null` for a bundled effect, and gets its other shape with VST3 hosting.
- Every kind of track takes effects: audio, bus, return and master. A track holds at most 16.
- **Where they sit:** after what comes into the track, before the track's own volume and pan. On a return they come after what the sends bring. On the master they come before the master's volume. A send still leaves a track after its volume, as in M3, so it carries the track's effects.

The summary that `project.getState` gives counts plugins beside clips.

## 2. One table for each effect, in the protocol file

`packages/protocol/schema/protocol.json` has a new part, `effects`: for each bundled effect its type, its name and its parameters. A parameter has:

- an **id that never changes**, with the unit in it where there is one: `band3.gainDb`, `highPass.frequencyHz`, `highPass.slopeDbPerOctave`
- a **kind**: `number` (with `min` and `max`, or the list of `values` it takes), `toggle`, or `choice` (with its `choices`)
- a `unit` for display and a `default`

Values are in real units: Hz, dB, ms. Nothing is a number from 0 to 1 that has to be translated.

The same table is used in three places, so they can't drift apart:

- The engine checks every value against it, and refuses what does not fit with the range or the options (section 3).
- `plugin.list` hands it out, with no project needed. That is what the agent reads to learn what it can set.
- The TypeScript side has it as `EFFECTS`, generated like the types.

`npm run check` holds each table together: ids are unique, and each default is a value its parameter takes. An engine test makes every effect of the table and checks that it reads every one of its parameters, so a parameter can't be in the table and ignored by the sound.

**A later version may add parameters, and never renames or reuses one.** A project written before a parameter existed reads it at its default.

**What comes from a project file is not trusted.** Commands are checked strictly. A file can still hold anything, so the engine reads a missing or wrong value as the default and a number outside its range as the nearest it can be. It never refuses to play.

## 3. The commands

| Command | What it does |
| --- | --- |
| `plugin.list` | The bundled effects and their tables. No project needed. |
| `plugin.insert` | Puts an effect on a track, at a place or last. Parameters not given start at their defaults. |
| `plugin.remove` | Takes it off. |
| `plugin.reorder` | Moves it among the effects of its track. |
| `plugin.bypass` | Switches it off without taking it away, or on again. |
| `plugin.setParameters` | Sets some parameters. The others stay. All of them, or none. |
| `plugin.getParameters` | The effect with its values, the track it is on, and its table. |

They behave like the commands of M3: checked against the schema, refused on a locked track when they come from the agent or MCP, undone as one step, usable in a batch.

**Refusals say what would fit.** An unknown effect comes back with the list of effects. An unknown parameter comes back with the ids the effect has. A number out of range comes back with `range`, a wrong choice with `options`. `at` points at the value: `/parameters/band3.gainDb`.

**Conflicts** follow the rule of record 4, section 11. An effect is a thing with an id: a change of its values or its bypass marks the effect, not its track. So the user can turn a band while the agent sets the same track's volume, or another effect on it. Putting an effect on a track, taking one off or moving one marks the track.

## 4. Version numbers stay as they are

The project format grows: `plugins` was an empty list by rule and is now filled. `schemaVersion` stays 1 and the protocol stays 2. No build has been given to anyone, so there is no older Groovekeeper that could meet a newer project. From the first release on, a change like this one raises `schemaVersion`. **This is the owner's to overrule.**

## 5. How an effect is built

- `engine/src/effects/effect.h` is what every bundled effect is to the engine: `prepare`, `set`, `reset`, `process`, its latency, and its curve if it has one. Nothing in it knows JUCE or Tracktion. An effect can be built and measured on its own, in the quick test program.
- `engine/src/effect_plugin.cpp` is the one Tracktion plugin that plays whichever effect it is given. Bypass is Tracktion's own "enabled", so a bypassed effect keeps the latency it reports.
- `process` runs on the audio thread: it takes no memory and waits for nothing.

The M4 plan said the effects would be built "on JUCE `dsp` blocks". The EQ does not need them: it is eight plain second-order filters, and writing them out keeps it free of JUCE and measurable to the last bit. Later effects use JUCE's blocks where they have what is needed (oversampling, delay lines); that is decided in the step that brings each effect.

**Changing a value rebuilds what is heard**, as every change does since M3. While a project plays, that is a short gap. Changes without a gap, and values that glide instead of jumping, come with step E6 of the plan.

## 6. The EQ

A high-pass, eight bands, a low-pass, and an output gain: 47 parameters.

- **Each band** is a bell, a low shelf or a high shelf, with frequency (20 Hz to 20 kHz), gain (±24 dB) and Q (0.1 to 18). The bands start spread from 60 Hz to 12 kHz, switched off.
- **Each pass** has a frequency and a slope of 12 or 24 dB an octave. It is flat up to its corner and 3 dB down at it (a Butterworth filter of order 2 or 4).
- **Q of a bell** is its frequency over the width between the two places where half its gain, in dB, is left. A shelf at the Q it starts with (0.71) goes from one level to the other without a bump; a higher Q gives it one.
- A cut takes back exactly what the same boost gave.
- With nothing switched on and the output gain at 0 dB, the sound passes untouched to the last bit. A band with 0 dB gain costs nothing.

The filters use the formulas of Robert Bristow-Johnson's "Cookbook formulae for audio EQ biquad filter coefficients". Those are formulas, not code; nothing was copied.

**The curve is the digital filter's own.** `responseDb` works it out from the same coefficients the sound passes through. Towards half the sample rate a digital filter's curve leaves the one an analogue filter would have: a bell up there is narrower, a low-pass falls faster. The EQ does not correct for that. What the track detail will draw is what is heard, at every sample rate.

**Something that is no number does not stay in it.** If a NaN or an infinity comes in, that block is silent, the filters forget what they heard, and the next block is as if nothing had been. Without this, one bad sample would silence a track for good.

What the tests measure (`engine/tests/effects_test.cpp`, `project_sound_test.cpp`):

| What | How | Result on the Windows PC |
| --- | --- | --- |
| The response is the curve | A click through the EQ, held against 36 tones from 20 Hz to 0.45 of the rate, for six settings at 44.1, 48 and 96 kHz | within 0.01 dB |
| The curves are the ones their names promise | Bell: gain at its frequency, half at the edges of its width. Shelf: gain at its end, half at its frequency. Pass: 3 dB down at its corner, 24.1 or 48.2 dB down two octaves on | within 0.001 to 0.15 dB |
| Nothing switched on | Noise through it | the same samples |
| Silence | Silence in; noise for a second and then silence | silence out; below -120 dB four seconds on |
| Extremes | All eight bands at 20 Hz or 20 kHz, ±24 dB, Q 0.1 or 18, each shape; passes that cross; full-scale noise, at 44.1 and 96 kHz | no NaN, no infinity |
| NaN and infinity coming in | One bad sample in a block | that block silent, the next one right |
| Blocks and channels | Blocks of 1, 7, 512, 4096; left with a silent right | the same samples; the right stays silent |
| In a project | A tone rendered through an EQ on a track, a bus, a return and the master; two in a row; bypass; undo | within 0.02 dB of what was asked for |
| Over the WebSocket | An EQ on the master by command, rendered | 6 dB down, as asked |

## 7. The window: who talks to the engine

SPEC section 3 names the stack: Electron, React, TypeScript, Vite. React 19.3.1 and Vite 8.4.6 were the current versions at the npm registry on 2026-12-29, both MIT. Vite was in the repository already at that version, brought by the test runner. `THIRD_PARTY.md` names them and what they bring.

- **The main process is the only one that talks to the engine.** It holds the connection and the token. The page gets no Node, no files and no token, as in M2.
- **The bridge is five functions:** send a command, ask for the engine's state, and be told of the engine's state, its events and its meters.
- **A command from the window is the user's hand, whatever the page says.** The main process writes `meta.source: "user"` itself. A test sends a command that claims to be the AI's, on a track marked "leave as is": it goes through, and the log says "user".
- **The window does not choose places on the disk.** `project.create`, `project.open`, `asset.import` and `render.export` with a path are refused when they come from the page. Where a project, an audio file or an export is will come from a dialog of the system, asked for by the main process (step W7). Until then a project is named when the app is started (`GK_OPEN_PROJECT`).
- Vite builds the page into `apps/desktop/dist/window`, and the main process loads it as a file. The page's content security policy lets it load its own files and nothing else.
- The page's code has a type check of its own (`apps/desktop/src/window/tsconfig.json`), because it knows a document and no Node. `npm run typecheck` runs both.

## 8. The window's copy of the project

The window holds a read-only copy of the project, kept up to date by the engine's events (`ProjectMirror` of M3, which now takes anything that can run a command and pass on events), where playback stands, and the engine's state. One small store of our own holds them (`apps/desktop/src/window/store.ts`); there is no state library.

**Nothing trusts the order in which answers and events arrive.** Between the main process and the window they travel by different roads. The app's own test showed it: about once in eight runs, the news "playing" reached the window before an older answer that said "stopped", and the window then showed "stopped" for good. So:

- **The project goes by its revision.** A change that arrives while the whole state is on its way is kept and looked at once the state is there: applied if it is the next one, passed over if the state has it already.
- **Playback has no revision.** An answer about it that an event overtook is thrown away and asked for again.

Both have tests on a made-up engine that delivers things in the wrong order.

**When the engine goes away**, the window keeps showing the project it had. The supervisor starts a new engine and opens the project again; the engine had written every confirmed command to the project's log before it answered, so what opens is the project as it was at the last answer. The window then fetches everything anew. If the project can't be opened again (its folder is gone), the engine still comes back, without a project, and the window says why.

## 9. The frame

One window, four panels, at the sizes of `docs/design.md` section 5: top bar 52, track names 224, agent panel 344, detail panel 236, track row 33, on the smallest screen the design is drawn for (1280 by 800, which is also the smallest the window can be made); the larger sizes from 1920 by 1080. Every colour, size and space in the page's style sheet is a token of `packages/design`, and the two families are loaded from its font files. A test reads the sizes and the fonts off the running window.

What is in the panels is the project in plain words: its name, tempo, time signature and key; each track with its kind, "left as is", "muted" and "solo", and how many clips and devices it has; where playback stands as bar.beat and time. **None of this is the final look of anything.** The components of the design system (step W2) and the timeline (W4) replace it panel by panel. The step exists so that those have a window that already follows the engine.

The window has no controls yet. Commands reach the engine through the bridge, which the test uses directly.

## 10. The compressor

Step E2, first part. Its table is in the protocol file like the EQ's: threshold (−60 to 0 dB, default −18), ratio (1 to 20, default 4), knee (0 to 24 dB, default 6), attack (0.1 to 250 ms, default 10), release (5 to 2500 ms, default 120), make-up gain (−12 to 24 dB), mix (0 to 100 %).

How it works follows Giannoulis, Massberg and Reiss, "Digital Dynamic Range Compressor Design" (Journal of the Audio Engineering Society, 2012), written here from the paper, in plain C++:

- **Levels are peak levels.** A full-scale tone is at 0 dB. The level is the larger of the two sides, sample by sample, and both sides get the same gain, so the picture between left and right does not move.
- **The curve.** Below the knee nothing happens, above it the ratio holds, within it one bends into the other.
- **The amount to turn down is held at its peaks** and let go with the release time, then smoothed with the attack time. A steady tone is so turned down by what the curve says for its peak, and the gain does not follow each single wave.
- **Attack and release are time constants:** after that time, 63 % of the way is covered. The fall after a loud passage takes the release time and the attack time together.
- **Make-up gain comes after**, and the mix adds the untouched sound to the compressed one (parallel compression). The compressor has no delay, so the two line up.

It measures the peak, not the loudness, and looks at nothing ahead of time. That is the limiter's work (step E3).

| What | How | Result |
|---|---|---|
| Level against the curve | A steady tone from −48 to 0 dB, at ratios 2, 4 and 20 and knees of 0, 6 and 18 dB | within 0.05 dB of the curve, written out a second time in the test |
| Attack | A level that jumps up, at 1, 10 and 100 ms | 63 % of the way after the time set, within 2 % |
| Release | A level that drops, at 50, 200 and 1000 ms | let go to 37 % after release and attack together, within 3 % |
| Nothing to do | A ratio of 1, a mix of 0, a threshold nothing reaches | the same samples, bit for bit |
| Both sides | A loud left and a quiet right | both down by the same amount |
| In a project | A tone through a compressor on a track, on the master; make-up, mix, bypass, undo; before and after an EQ | to the sample (2 millionths of full scale) what the compressor makes of the file when run by hand |

**Tests that hold for every bundled effect**, whichever it is, read the list from the protocol and so cover each new one from the day it is added: silence stays silence; every parameter at its lowest, at its highest and at twelve random settings gives numbers; the sound is the same however it is cut into blocks; after a reset it is the same again; something that is no number, coming in, does not stay.

## 11. A sidechain is a parameter that names a track

SPEC section 7 asks for a compressor "with sidechain input". SPEC section 6 lists no command for one.

**So it is a value like any other**, set with `plugin.insert` and `plugin.setParameters`: `sidechainTrackId`, the id of the track to listen to, or `null` for none. For that the tables get a fourth kind of parameter, `track`, and a parameter value may be `null`. No command is added, and a plugin in the project has the fields it had. **This is the owner's to overrule:** the other way would be a command of its own (`plugin.setSidechain`) and a field of its own on the plugin.

- **What is listened to** is what the other track puts out: after its effects and its volume, before its mute. A track that is muted can still be listened to, which is how a kick that is not meant to be heard makes room in a bass. Audio tracks, buses and returns can be listened to. The master can't: everything gets to it.
- **An effect that is switched off listens to nothing.**
- **The sound must not come back to where it started.** A track's sound goes on to the bus it plays into, to the returns it sends to, and to every track with an effect that listens to it. A route, a send or a sidechain that would close a loop through any of the three is refused, and the refusal lists what can be listened to instead. This also closes a gap M3 left: a bus that sends to a return which plays back into that bus was accepted.
- **Removing a track that is listened to** leaves the effect listening to its own track again. If the listening effect is on a track marked "leave as is", the agent can't remove the other track.
- A project file that names a track which is not there (edited by hand) plays: the effect listens to its own track, and the problem is named.

| What | How | Result |
|---|---|---|
| A track listens to another | A tone on one track, on the other a tone that starts later, muted | before it starts: the first tone as it is. After: down by what the curve says for the other's level. To the sample the same as the compressor run by hand on the two files: the other track arrives with no delay |
| After volume and effects | The other track 6 dB down; with an EQ that takes 9 dB | turned down by that much less |
| Where | On a track, a bus, the master; listening to a track, to a bus | the same samples each time |
| What comes after | A second compressor and an EQ after the listening one; two listening ones in a row | they get this track's sound, and nothing of the other track's |
| Commands | Its own track, a missing track, the master, a loop through a route, a send or a second sidechain; removal; undo; "leave as is" | each refused or carried out as described above |

## 12. What is not done, and what needs a person

- **Nobody has listened to it.** The numbers say the EQ does what its curve says. Whether it sounds right is for the owner's ears.
- **A change while the project plays leaves a short gap** (section 5), until step E6.
- **Linux runs the same tests in CI; macOS does not since 2026-12-29**, when the owner had it switched off until further word. The EQ (step E1) passed there before that. Nothing later has run on macOS. Nobody has heard either system.
- **A look at the frame.** The tests read sizes, fonts and words off the window. Whether it looks as the design means it to is for the owner's eyes, on each system.
- **The compressor has no filter on what it listens to**, and only the compressor can listen to another track. The gate and the de-esser listen to their own.
