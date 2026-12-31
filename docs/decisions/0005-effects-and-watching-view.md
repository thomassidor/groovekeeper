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

**Changing a value rebuilt what is heard**, as every change did since M3, which was a short gap while a project played. Since step E6 a value is changed on the song as it stands, and glides: section 16.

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

## 12. The gate, the de-esser and the bus compressor

Step E2, second part. Each has its table in the protocol file and is plain C++ like the others. None of the three can listen to another track.

**The gate** (`gate`): threshold (−80 to 0 dB, default −40), ratio (1 to 20, default 10), range (0 to 80 dB, default 40), attack (0.1 to 100 ms), hold (0 to 1000 ms), release (5 to 2500 ms).

- What is under the threshold by x dB comes out under it by x times the ratio, and never more than the range down. A high ratio shuts (a gate), a low one turns down gently (an expander). One effect, because the two differ by one number.
- It opens with the attack, stays as open as it was for the hold, and closes with the release. A hold longer than half a wave of the lowest note keeps it from closing between one wave's peak and the next.
- **It starts closed.** A sound that begins on the first sample is let in over the attack time, as it is anywhere else in the song.
- Levels are peak levels, as in the compressor. Fully open, the sound passes untouched, to the last bit.

**The de-esser** (`deEsser`): frequency (2000 to 12000 Hz, default 6000), threshold (−60 to 0 dB, default −30), the most it takes away (0 to 24 dB, default 8).

- It listens to what a 12 dB high-pass at its frequency lets through and measures how loud that is, as the mean of its square over 2 ms. What is over the threshold there, up to the most, is how far a high shelf at the same frequency is turned down: far above the frequency by all of it, at the frequency by half of it in dB, below it by nothing.
- **Two things were tried first and dropped, because the measurements said so.** Splitting the sound in two at the frequency and turning down the upper part: the two parts are shifted against each other by the filter, so a tone six times above the frequency came down by 11 dB where 15 were asked for, and around the frequency the parts add up to more than came in. And taking the level from single samples: a tone at a quarter of the sample rate can sit between the samples, and read up to 3 dB low.
- It reacts within a few milliseconds and lets go over 80 ms. Those are not settings.

**The bus compressor** (`busCompressor`): threshold (−40 to 0 dB, default −12), ratio (1 to 10, default 2), attack (1 to 100 ms, default 10), release (50 to 2000 ms, default 300), "reacts above" (20 to 300 Hz, default 20), make-up gain, mix.

- **It measures loudness, not peaks:** the mean of the squared sound over 10 ms. A square wave and a tone with the same peak are 3 dB apart to it. One sample at full scale passes untouched. Because of those 10 ms it can't react faster than that, which is why its attack starts at 1 ms and not at 0.1.
- **What it measures passes a 12 dB high-pass first** ("reacts above"), so that a bass drum need not make the whole mix duck. The sound itself does not pass that filter.
- The knee is always 6 dB wide.
- Levels are those of a steady tone, with full scale at 0 dB: the same sound reads the same on the compressor and the bus compressor if it is a tone, and lower on the bus compressor the more its peaks stand out.

| What | How | Result |
|---|---|---|
| Gate: level against the curve | A steady tone from −70 to −10 dB, ratios 2, 4, 20, ranges 20 and 80 dB | within 0.05 dB |
| Gate: times | A level that jumps up at attacks of 1, 10, 50 ms; one that drops at holds of 0 and 100 ms and releases of 50 and 200 ms | 63 % open after the attack, within 2 %; untouched through the hold; 63 % closed after hold, release and attack together, within 3 % |
| De-esser: a tone far above the frequency | At −25, −15, −5 dB with a threshold of −20 | brought down to the threshold, or by the most it may take, within 0.15 dB |
| De-esser: its shelf | At 44.1 and 96 kHz | half at the frequency, nothing a decade below, never above 0 dB anywhere |
| De-esser: any tone | At 3, 5, 8 and 15 kHz with the frequency at 5 kHz | what its shelf says for what it hears, within 0.15 dB |
| De-esser: a low tone with a high one | 200 Hz and 10 kHz together | the low one within 0.02 dB of what it was, the high one down by 12 dB within 0.5 |
| Bus compressor: level against the curve | A steady tone from −36 to 0 dB, ratios 2, 4, 10 | within 0.1 dB |
| Bus compressor: "reacts above" | A loud tone at 50 Hz, with the setting at 20 and at 300 Hz | turned down, and passed bit for bit |
| Nothing to do | Each of the three with nothing over (or under) its threshold | the same samples, bit for bit |
| In a project | A gate, a de-esser, a bus compressor on a bus, and all three in a row | to the sample what they make of the file when run by hand |

**How low tones read.** The compressor, the gate and the bus compressor let go a little between one wave's peak and the next. For a tone at 1 kHz that is less than 0.1 dB. For the bus compressor at 50 Hz it is up to 0.7 dB, because there the loudness itself moves with each wave. The tests say which margin they use and why.

## 13. Stereo width, saturation and the limiter

Step E3. Each has its table in the protocol file and is plain C++ like the others.

**Stereo width** (`stereoWidth`): width (0 to 200 %, default 100), "mono below" on or off, and its frequency (20 to 500 Hz, default 120).

- The sound is split into what both sides share and what they differ by. The width is a gain on the difference: 0 % is mono, 200 % is twice the difference. "Mono below" puts a 12 dB high-pass on the difference, which leaves the low end in the middle whatever the width.
- At 100 % with "mono below" off, and for a sound that is the same on both sides, it passes the sound to the last bit.
- It is no louder in mono for being wider: what both sides share is never touched.

**Four times the sample rate** (`oversampling.h`), which the saturation and the limiter share.

- Bending a wave makes overtones. Those above half the sample rate come back down as tones that were never played. So what bends is done at four times the rate, and the way there and back is ours: two doublings, each a linear-phase filter made as a Kaiser-windowed sinc, 139 taps and 27 or 28.
- Written here rather than taken from JUCE's `dsp` module because the effects are plain C++ without JUCE (section 5), and so that its filters can be measured: flat within 0.001 dB to 20 kHz at 44.1 kHz, and 98 dB down from where sound would fold back.
- Up and down again with one and a half samples in between is 76 samples late, at any sample rate.

**The saturation** (`saturation`): drive (0 to 36 dB, default 6), output gain (−36 to 12 dB), mix.

- The curve is the hyperbolic tangent: a straight line for quiet sound, bending from about 12 dB under full scale. It adds odd overtones and no even ones.
- **Four times the rate was not enough by itself.** With much drive the wave is nearly square, and a square wave's overtones fall off slowly. So each sample is also not read off the curve, but is the curve's mean over the stretch from the sample before to this one, worked out exactly from the curve's integral (antiderivative anti-aliasing: Parker, Zavalishin and Le Bivic, DAFx 2016). Three taps after it make up for the half dB it would dull at 20 kHz.
- **What folds back below 20 kHz, measured** on a full-scale tone at 997, 4999 and 9973 Hz, at 44.1 and 48 kHz, added up and counted against the tone: under −120 dB with no drive, under −86 dB at 12 dB of drive, about −47 dB at the worst with 24 and 36 dB of drive. At the default drive on a tone 12 dB under full scale: under −140 dB. So it is clean where a mix would use it and audible only where the sound is a square wave already.
- **It is no limiter.** A square wave that holds only what the sample rate can carry goes over its own top: steady tones come out up to 2.3 dB over full scale at the most drive, single peaks at an onset and in noise up to 5 dB. The description says so.
- It is 76 samples late and says so. The untouched sound for the mix is held back as long: at a mix of 0 the sound comes out as it went in, 76 samples later, to the last bit.

**The limiter** (`limiter`): gain (−12 to 24 dB, default 0), ceiling (−12 to 0 dB, default −1), release (10 to 1000 ms, default 100).

- **It counts between the samples too** (true peak): it looks at the sound at four times the rate, and between those points with a parabola through three of them.
- **It looks 5 ms ahead**, which is not a setting. For each sample: the gain that would put its surroundings at the ceiling; the lowest of those over the 5 ms to come; let go of with the release; and the mean of that over 5 ms, which makes the way down a slope and not a step. The gain a sample gets is a mean of values that are each at most its own, so it is never more than it needs.
- One gain for all channels. Sound under the ceiling passes to the last bit.
- It is late by 5 ms and 37 samples: 258 samples at 44.1 kHz, 277 at 48 kHz.
- **What it can't see all of:** sound right under half the sample rate. The filter that takes the sound to four times the rate lets go there, as that of any true-peak meter does. White noise up to half the rate came out up to 0.28 dB over the ceiling. Music has next to nothing there. Sound with nothing above 20 kHz stayed within 0.03 dB.
- The samples themselves are never over the ceiling.

**A fault in Tracktion Engine, found by these tests and fixed as a patch.** The saturation was the first effect here that is late. Rendering through it, the file began with 76 samples of silence and its first block lost 76 samples at its end: Tracktion Engine 3.2.0 drops the samples for latency from the wrong end of the first block. One line, in `engine/patches/tracktion-3.2.0-render-latency-offset.patch`, applied by the build like the JUCE patch and recorded in `THIRD_PARTY.md`. The same line was in their `develop` branch on 2026-12-29. **Not yet reported to its makers: that is a message to other people, and the owner's to send or to ask for.**

| What | How | Result |
|---|---|---|
| Width: the two parts | Width 0, 50, 100, 150, 200 % on a sound that differs between the sides, sample by sample | the difference times the width, the shared part untouched, within 0.0000001 of full scale |
| Width: "mono below" | Tones from 40 Hz to 8 kHz, at 44.1 and 96 kHz | the difference on the high-pass's curve within 0.02 dB, the shared part within 0.01 dB |
| Oversampler: the filters | Their response worked out from the taps | within 0.001 dB to 20 kHz; 98 dB down where it matters |
| Oversampler: the way up | One sample, and tones | the sample comes out as it went in and nothing at the places of the other samples, within 0.000000001; between the samples a tone is the tone, within −90 dB |
| Saturation: quiet sound | Tones at −60 dB from 20 Hz to 20 kHz at 44.1, 48 and 96 kHz; sample by sample | within 0.02 dB; the same samples 76 later |
| Saturation: the curve | A low tone at 0 to 24 dB of drive, −36 to 0 dB | its top at the hyperbolic tangent, within 0.05 dB |
| Saturation: overtones | The third and fifth against what the curve gives, the second and fourth | within 0.05 dB; under −120 dB |
| Saturation: what folds back | See above | bounds of −120, −80, −45 and −40 dB at 0, 12, 24, 36 dB of drive |
| Limiter: true peak | Measured in the tests at 16 places a sample with a sinc of their own. Tones at a quarter, a sixth and an eighth of the rate sampled beside their tops; tones setting in; noise to 20 kHz 12 dB over; a square wave; clicks; a burst; a sweep. Ceilings −1 and −6 dB, at 44.1, 48 and 96 kHz | tones, clicks, burst and sweep within 0.01 dB of the ceiling; noise to 20 kHz within 0.05; the square wave within 0.1; white noise to half the rate within 0.35 |
| Limiter: no more than needed | A steady tone, once settled | within 0.01 dB under the ceiling |
| Limiter: the slope | One sample 12 dB over, in a steady level | nothing until 5 ms before; down by the same step each sample; at the gain it needs when the click comes; what is left after one release time is 1/e, within 2 % |
| Limiter: both sides | A loud left and a quiet right | the same gain on both |
| In a project | The saturation on a track, a bus, the master, two in a row, beside a track without one, and on the track a compressor listens to; the limiter on the master, and after a saturation | the same samples as by hand, at the place of the sound |

## 14. The reverb and the delay

Step E4. With these two, all ten effects of SPEC section 7 are there.

**The reverb** (`reverb`): pre-delay (0 to 250 ms, default 20), decay (0.2 to 20 s, default 2), size (0 to 100 %, default 50), damping from (1000 to 16000 Hz, default 5000), damping (0 to 90 %, default 50), mix (default 30 %).

- **The decay is a time in seconds, and it is the time that is measured.** That is why it is ours and not JUCE's reverb, whose "room size" and "damping" are numbers from 0 to 1 that no one can hold against a clock.
- Sixteen delay lines, each a prime number of samples long, that feed each other through a Hadamard matrix. Mixing like that neither loses nor adds sound, so how fast the room dies away is set in one place: each line turns down by exactly what its length is of the decay time. (A feedback delay network after Jot and Chaigne, 1991.)
- Above the damping frequency each line turns down more, so that the decay there is shorter by the damping.
- The size is the lines' length: from a quarter to all of 30 to 110 ms.
- Before the lines: the pre-delay, and four short all-pass filters a side that smear a click into a cloud.
- Left goes into every second line, right into the others, and each side is read from all sixteen with signs of its own: the sides differ even for a sound from the middle, and a sound on one side fills both.
- **How loud it is depends on the decay**, as in a room: one that holds its sound four times as long holds four times as much. At the default settings a steady sound comes out about as loud as it went in. Not evened out, because then a short room would be loud at its start.
- **Nothing in it moves.** Many reverbs sway their delays slowly to hide ringing. This one does not, which is what makes its decay exact and its sound the same on every run. Whether it rings on a drum at a long decay is for ears.
- No filters on what goes in or comes out: an EQ before or after it does that.

**The delay** (`delay`): follows the tempo (default on), note (1/2 to 1/32, with dotted and triplet values; default 1/4), time (1 to 2000 ms, used when it does not follow the tempo), feedback (0 to 95 %, default 35), ping-pong, low cut and high cut (out of the way at 20 Hz and 20 kHz, the defaults), mix (default 30 %).

- **Where the tempo comes from.** An effect can now say that it follows the tempo (`followsTempo`), and is then told the tempo before each block (`tempo`). The plugin wrapper reads it from Tracktion's tempo map at the place the block starts. The tempo is the project's: quarter notes a minute, in any time signature.
- **A change of tempo inside a block is heard from the next block on**, and then the echoes fade over 30 ms from the old time to the new one. They do not jump, and they do not slide in pitch as a tape would.
- **The time is a whole number of samples**, the nearest one. An echo is at most half a sample (10 millionths of a second) from where the arithmetic puts it, and in return it is the sound itself to the last bit, not something read between two samples that loses highs each time round.
- The longest time is 6 s: a half note at the slowest tempo a project can have.
- The cuts sit where sound goes into the delay, so each echo passes them once more than the one before.
- Ping-pong: both sides go in as one, and the echoes come from the left and the right in turn, each quieter by the feedback.
- **The mix defaults to 30 %** for both, which is right on a track. On a return track it must be 100 %, and both descriptions say so. The other way round, an effect put on a track at its defaults would leave nothing of the track.

| What | How | Result |
|---|---|---|
| Reverb: decay | One click in; the sound still to come added up from the end; a line through that from 5 to 35 dB down. Decays of 0.5, 2 and 8 s, sizes 0, 50, 100 %, at 44.1 and 96 kHz, left and right | within 2 % of the setting (the tests allow 3) |
| Reverb: evenness | Noise for a second, then the level every half second | 60 dB over the decay time, each step within 2.5 dB; nothing left in the end |
| Reverb: damping | Decay 3 s, damping from 2 kHz by 50 and 80 %; the part under 300 Hz and the part over 12 kHz | lows within 5 % of the decay; highs within 10 % of the shortened one |
| Reverb: pre-delay and mix | A click; noise | silent until the pre-delay and the shortest line have passed; at a mix of 0 the sound to the last bit |
| Reverb: the sides | The same noise on both sides; noise on the left only | left and right alike by less than 0.1 (1 would be the same, 0 nothing in common); as loud on both sides, within 1.5 dB |
| Reverb: how loud | Steady noise | within 0.5 dB of what went in at the defaults; 6 dB more at four times the decay |
| Delay: times | Each note value at a tempo; 1/2 at 20; milliseconds | the sample count to the sample |
| Delay: echoes | A short noise, feedback 0, 50, 95 % | each echo at its place, quieter by the feedback, within 0.000001; the first to the last bit |
| Delay: ping-pong | A click | left, right, left: the other side silent each time |
| Delay: the cuts | A tone under the low cut, one over the high cut, one between | each echo down by the filters' curve once more, within 0.1 to 0.3 dB |
| Delay: a change of tempo | A steady tone, 120 to 90 | the old echo to the sample before, the new one to the sample from 30 ms after, no step in between larger than the fade explains |
| In a project | The delay at tempo 100 against a run by hand at 100, and at 120 to show the difference; a click before a change of tempo and one after, also in six-eight; the reverb on a return track | the same samples; each click back one eighth later in its own tempo, to the sample |

## 15. Automation

A track's `automation` is a list of lanes. A lane names what it automates and holds points, each a beat and a value in the unit of the thing, with straight lines between them. Curved lines are left out of v1, as the plan said.

**What can be automated.** A track's volume (dB) and pan, the level of one of its sends (dB), and a number of one of its effects. Of an effect's parameters only numbers that take every value between a lowest and a highest: a switch, a choice, a slope of 12 or 24 are set, not drawn. Two numbers are marked `automatable: false` in their table, the reverb's size and its pre-delay: a change of either moves where the sound is read from, which is heard as a click. `plugin.list` hands the mark out with the rest of the table, and a refusal lists the ones that can.

**Three commands.** `automation.setPoints` puts a whole lane in place of what was there, `automation.clear` takes a lane away, `automation.get` reads a track's lanes. A lane is set whole because that is how an agent thinks of one ("fade the send in over the last two bars"), and a whole lane is one step of undo. Up to 4000 points a lane, 200 lanes a track.

**The rules of a lane.** Beats never go down. Two points at one beat are a jump: before that beat the first value, from it on the second. A third at the same beat is refused. A value outside the range of its thing is refused with the range. Before the first point the value is the first point's, after the last the last's: one point is one value for the whole song.

**The plain value and the lane.** While a lane is there, the plain value of the same thing is not heard, and setting it (`track.setVolume`, `track.setPan`, the level in `track.setSend`, that parameter in `plugin.setParameters`) is refused with the lane named and the two commands that change it. A change that would silently do nothing is worse than a refusal that says why. The plain value is kept, and is back when the lane is cleared.

**What goes with what.** A lane goes when its thing goes: with the effect on `plugin.remove`, with the send when it is removed, and with the return track a send went to when that track is deleted, which touches the sending track and so respects its lock. Undo brings each back with its thing, because undo is the difference between two states.

**How it is played, and why not by Tracktion's own curves.** Tracktion reads an automated value once for each block of sound. A fade would be heard as steps, as many a second as there are blocks, and a render would differ from playback with the size of the block. So the engine plays lanes itself, from the time of the sound:

- A lane is turned from beats into seconds once, when the song is built. Where the tempo changes under a line a point is added, so that a line straight in beats is played as that, over any tempo map.
- **Volume and pan** are played by a plugin of ours right before Tracktion's own volume and pan, which is left at 0 dB and the centre meanwhile. It works out the gain of every sample. -100 dB and below is silence, the pan law is the linear one, both as for the plain values.
- **A number of an effect** is set every 64 samples (1.3 ms at 48 kHz), counted from the start of the song and not from the start of a block, so the sound is the same whatever the block size. For that, an effect's values are now worked out once into a table that the audio thread can read and change without taking memory; the EQ, the one effect that took memory when its values changed, does so no more, and each of its filters has a place of its own, so that a band whose gain passes through 0 dB does not disturb the others.
- **A send's level** can't be played inside Tracktion's send, which has one gain for a block. An automated send goes by a track nobody sees: the send goes there at 0 dB, the level is played there sample by sample, and from there it goes on to the return track. The tests show this to arrive on the same sample as a plain send.
- **An effect that is late.** Tracktion gives a plugin the time of the sound that comes out of it. Volume and pan behind a late effect are therefore on the sound, to the sample. For a late effect's own numbers the engine reads the lane for the sound that goes in.

What was checked, on Windows 11:

| What | How | Result |
| --- | --- | --- |
| The commands | Each with a case that fits, one that does not, a locked track, a conflict and undo; ranges, the order of points, a third point at one beat; what can't be automated, with the list of what can; the plain setters refused while a lane is there; lanes going and coming back with their effect, send and return track | as written |
| A lane on its own | Values on and between points, at jumps, at the ends; read on from the last place, forwards, backwards and in leaps, against reading afresh; over two changes of tempo against the line in beats | the same to the last bit, and within 0.000000001 over tempo changes |
| No memory on the audio thread | Every piece of memory the test program takes is counted while every automatable number of every effect is moved and the effect run, 1200 steps each | none, for all ten effects |
| Volume, in a project | A rise, a jump, a fall to silence and back, against the sound times the gain worked out for every sample | within 0.000002, the limit of a 32-bit sample; the jump lands between the two right samples |
| Pan, and both together | The same way | within 0.000002 |
| A line over a change of tempo | The same, with the value found from the time by way of the beat | within 0.000002 |
| Behind a late effect | A lane that silences one beat exactly, behind the saturation | within 0.000002: not a sample early or late |
| A bus and the master | Volume on a bus, volume and pan on the master, a second track beside | within 0.000004 |
| A send | A lane on one send of a track with two, another track sending to the same return | within 0.000006; the other sends as they were; a muted track sends nothing |
| A number of an effect | A band of the EQ: its gain through 0 dB, then its frequency swept. Against the effect run here in steps of 64 with all values handed over anew each step | within 0.000002; no step is heard as a click |
| A late effect's own number | The saturation's drive with a jump on a step | within 0.000002 |
| Behind a late effect | The compressor's make-up gain behind the saturation, with a jump inside a step | within 0.000002: the steps are counted from the sound, not from the block |

What this leaves:

- **A number of an effect moves in steps of 64 samples.** That is fine for a fade or a sweep; a very fast change of a gain inside an effect has a faint edge at 750 steps a second. Volume, pan and sends have none.
- **The delay's time, automated, is a chain of 30 ms crossfades**, not a tape that speeds up: no change of pitch.
- **A late effect's number is timed for the sound that goes in.** One that works on what comes out (the saturation's output gain, its mix) is therefore early by the effect's lateness: 1.6 ms for the saturation, about 5 ms for the limiter.
- **The limiter with its ceiling automated downwards** can let through, for its 5 ms, what was within the ceiling as it was a moment before.
- **Stopped, a lane has the value of the place the song stands at.** Only renders are measured to the sample. What a change does while the song plays is in section 16; how it sounds is the owner's to check.
- **An automated send costs one hidden track.**

## 16. Changes without a gap, the loop, and solo for listening

**What was wrong.** Every change built the whole song anew: playback stopped, the song was made again, playback went on from where it was. Heard, that is a gap at every command, and an agent that mixes sends many.

**Two ways to show a project, and when each is used.** The engine keeps the project it last built the song from. When a new one comes, it compares what the song is *made of*: the rate, the tempo map, the files, and for each track its kind, where it plays to, its clips, where its sends go, and which effects it has in which order. If that is the same, only values differ, and they are changed on the song as it stands. If not, the song is built anew as before. So:

| Changed in place, playing on | Builds the song anew |
| --- | --- |
| a track's level, pan, mute and solo | clips: added, moved, cut, their gain, fades and stretch |
| the level of a send | a send that comes or goes; where a track plays to |
| the values of a bundled effect | an effect that comes, goes or changes place |
| an effect switched on or off | the same for an effect that is late (the saturation, the limiter) or that listens to another track |
| automation: a lane that comes, changes or goes | the lane of a send's level coming or going (it has a hidden track, section 15) |
| | stretched audio that has been made (section 17) |
| names, colours, sections, the brief, locks: nothing at all | tempo, time signature, tracks added or deleted |

A file the song plays that is gone or was written to again also builds the song anew, whatever changed.

The full build stays, and is the reference. `showProject` takes `Show::afresh` to ask for it, and the tests hold the two against each other.

**From the engine's thread to the audio thread.** A plugin of ours gets its new values in a box with a lock that the audio thread only ever tries: if the engine's thread is at the box that instant, the audio thread takes the values a block later. It swaps, so it neither takes nor gives back memory; what it had goes back the same way and ends on the engine's thread. Tracktion's own things (a track's volume and pan, mute, a send's level, a plugin switched off) are set the way Tracktion means them to be set while it plays.

**No clicks.** A value that jumps while sound runs through it is heard as a click. So:

- a track's level and pan are ramped by Tracktion;
- with a lane on either, our plugin does both, and goes over from what was heard to the new in 20 ms, also when a lane comes or goes;
- a plain number of an effect that changed goes to its new value in 20 ms, in the same steps of 64 samples as automation. Switches, choices and the two numbers that can't be automated change at once;
- none of our own glides happens at the start of a render: there is nothing heard to go over from, and a render must not depend on what was played before it. An effect's number does not glide while the song stands still either.

**The loop.** `transport.setLoop` takes a stretch from one position to another, each as bar and beat, beats or seconds, or `null` for none. It is not part of the project: it is not saved or undone, and it is kept until it is changed or another project is opened, also when the song is built anew. `Transport` says where it is, in seconds and in beats. A loop that would start at or after the end of the last clip is refused with the range; one that ends after it is cut there. A render has nothing to do with it.

**Solo and mute for listening only.** SPEC says they "must not change the project or the export". `transport.setListening` takes the list of tracks soloed and the list muted, each whole; a list left out stays. The engine lays them over a copy of the project for what it plays, and nowhere else: the project, its log, its history, the events about it and every render are untouched. `Transport` carries the two lists, so that every window shows the same. They go with their track when it is deleted, and all of them when another project is opened. Being only values, they are always changed in place.

Why two commands on `transport.` and not a flag on `track.setSolo`: the project's solo is part of the mix as saved, and the agent may use it for a reason. What the user's ear wants for a moment is another thing, and must never look like the first in a log.

What was checked, on Windows 11:

| What | How | Result |
| --- | --- | --- |
| The same render both ways | A song with a bus, two returns, six effects and a send's lane. After each of 36 commands the song as changed in place is rendered, then built anew and rendered: fifteen of levels, pans, mutes, solos, a send, undo and redo; seven of the values of all six effects, the reverb's size among them; three that switch an effect off or on; eleven of lanes | the same to the last bit, every time, and each change is heard in the render |
| What must build anew does | Eleven commands of the right column | built anew, each one |
| What is not heard | Names, colours, the brief, a section, a lock, the key | the song is left alone |
| No gap while playing | A steady tone on the clock (what a sound card would be given, block by block). The level down by 12 dB | no block quieter than the new level or louder than the old; playback never stopped; the position is where the clock says |
| How soon | From the command to the first block that is wholly at the new level | 60 to 67 ms in ten runs. Under 1 ms of it is the command with its line on the disk; most is Tracktion's own ramp. The meter, which is sent 20 times a second and holds the highest level in between, shows it after 100 to 155 ms |
| No click | The biggest step between two samples while a change is made, against the step it would be if made at once | level: 0.00016 against 0.374 (Tracktion's own ramp of 50 ms). An effect's gain: 0.0063 against 0.125. A lane that comes: 0.0005 against 0.188. A mute and back: under 0.0003 against 0.063 |
| The loop | Played round for a second on the clock; a change in place and one that builds anew under it; another loop while playing; none | stays inside to 50 ms, comes round, is kept; without one playback runs on |

**A new loop reaches what plays at once.** Tracktion keeps the loop in two places: the transport, where it is set, and the play head, which plays. It carries it from the one to the other only about five times a second, and a seek in between is held to the loop the play head still has: with a new loop and a seek into it, the old stretch went on playing for up to a fifth of a second, longer on a computer that is busy. It showed as a test that failed now and then, on the build machines and here, with a place inside the old loop. The engine now gives the play head the loop itself when it is set. If the place that plays is outside the new loop it goes to the loop's start, as it did before, only without the wait. The test holds the place to the new loop from the first look on, with a seek and without one.
| Over the WebSocket | Loop set in seconds and bars and answered in both; refusals; solo and mute for listening while playing, read off the meter; revision, project and events; a render with a track muted for listening; a deleted track; another project | as written: the render has both tracks, the revision did not move, nobody was told the project changed |

The plan's check said "visible in under 100 ms". What the window shows of a command is the project, and the event with the change is sent before the command's answer. The sound follows within 67 ms here. The meter is the one thing that is later than 100 ms, and it is so by its own design: it reports the loudest moment of each 50 ms.

What this leaves:

- **A lane that comes or goes on a track's volume while it plays** hands the level from Tracktion's ramp to ours. Each is smooth, and the tests see no click, but for some 20 ms the two do not add up to exactly the level before or after. Not heard in a render.
- **A number that glides is heard on its way.** The delay's time, changed while it plays, is the chain of crossfades of section 15 for 20 ms.
- **A lane that takes over a number of an effect** does so at once: from the plain value to the lane's, with no glide.
- **A build anew is still a gap**: every row of the right column. Adding an effect is the one an agent will do most while the user listens.
- **The times are from one computer**, with the clock and not a sound card. A sound card adds its own buffer.

## 17. Stretching is a job

**What was wrong.** A stretched clip plays a file of its own, made once and kept in the project's cache (decision 4). It was made while the song was built: for a long recording the engine answered nothing for as long as that took, half a minute and more.

**Now.** The engine that serves commands builds the song at once and leaves out what is not there yet. A clip whose stretched audio is still to be made is silent and named in the transport's warnings ("is being stretched"), and the making runs beside the commands, on up to eight threads as before. It is a job of kind `stretch`: `job.progress` says how far it is about ten times a second, by the frames read and written, and once when it is over. Then the song is built anew, playback goes on from where it was, and `transport.changed` tells every client, with the warning gone.

- **Nobody starts it.** `clip.setStretch`, an import, an undo: whatever leaves the song waiting for stretched audio starts the job, after the command's answer. One runs at a time.
- **It follows the project.** If what is being made is no longer all the song waits for (another ratio, the stretch taken back, another project), the job is ended as `cancelled`, leaves nothing half-made, and a new one starts for what is waited for now. What it had finished stays in the cache.
- **It is not cancelled by hand.** `job.cancel` on it is refused with the way that works: take the stretch back. A cancelled job with the stretch still asked for would only start again.
- **A render waits.** `render.export` is refused with BUSY and the id of the job while it runs: a render needs all of the audio, and two makers of one file would be in each other's way. The client has `renderWhenReady`, which waits for the job and asks again; the import tool uses it.
- **What can't be made is said once.** A job in which a file could not be made ends as `failed` with how many. Those clips are silent and named ("could not be stretched"), and the engine does not try them again until it is started anew.
- **The full build still makes them itself**, without a job: the render's own build, and the tests that hold a render against numbers.

Two things found on the way:

- **Tracktion remembers what it saw at a path.** A file that was gone when it last looked stayed silent after it was made, because nobody told Tracktion to look again. The build now does, for every file a clip plays. Before, a file that was deleted and made again under the same name was played from the old, deleted one, which went unnoticed because the name says everything the file is made from.
- **A file in the cache that broke off in the middle was taken for a whole one.** A WAV file says at its start how long it is, and the check believed it. The test for this passed for the reason above: Tracktion went on playing the old file. Played for real, a render of such a file never ended. The check now also holds the file's size against what it says, for stretched audio and for the decoded copies of FLAC, Ogg and MP3 files, and both tests now see the file made again. The engine itself writes these files beside their place and moves them there when they are whole, so a half one takes a fault of the disk or a hand.

What was checked, on Windows 11:

| What | How | Result |
| --- | --- | --- |
| The song is there at once | 30 seconds of stereo noise, stretched by a tenth, shown without waiting | 1.6 ms, against 3.1 seconds for the making |
| Made, with its progress | The job to its end | told 30 times, never backwards, 1 at the end; the file is in the cache, nothing half-made beside it; the song then renders to the same samples as when the build made the file itself |
| Given up half-way | Ended after 30 ms | `cancelled`, no file and no half file; asked for again it is made, and sounds the same |
| It follows the project | A track added; another ratio; the stretch taken back | the same work goes on; not what is waited for; nothing is waited for |
| It can't be made | A file in the way of the cache folder | `failed`, 1 of 1; said once; not tried again |
| Over the WebSocket | A 40-second clip stretched: commands meanwhile, the warning, a render, `job.cancel`, undo, redo, a render at the end | the answer to `clip.setStretch` comes at once; the engine answers while it works; BUSY with the job's id; undo ends the job as cancelled; redo makes it to the end with rising progress; the render has the tone 45 seconds in |
| The import tool | A made-up Set with a warped clip, imported and rendered | the render waits for the job and comes out as before |

What this leaves:

- **Until its audio is made a clip is not there for the engine**: not heard, and not counted in the length of the song either. A song whose only clip is being stretched has "nothing to play" for that long. The window draws clips from the project, so it shows the clip all the while.
- **A change that builds the song anew while a stretch job runs** is a gap as always; the job goes on if it still makes what is waited for.
- **Half-made files of an engine that was ended in the middle** stay in the cache for a day, like stretched files nobody plays any more.

## 18. Third-party plugins

A project can hold VST3 plugins that are not ours. What we can't see into, we keep whole and name plainly.

**In the project.** A plugin of the type `vst3` says which plugin it is (`plugin`: the id a scan gave it, with its name and its maker, so that it can be named on a computer that does not have it) and keeps its settings as a file (`state`: a file in the project's `plugin-state` folder, in the plugin's own format, with its size). The engine writes these files and never changes one: a file is named after the plugin's id and a hash of what is in it. `state` is null while the plugin is as it came. Its `parameters` are empty: reading, setting and automating them is step E8, and until then those three commands refuse with where the plugin is set, its own window.

**Finding them.** `plugin.scan` is a job of kind `scan`. Each plugin file is opened in a process of its own (the engine program, run with `--scan-plugin`), with a time limit of 30 seconds unless another is given. A file whose scan crashes, runs out of time or finds nothing goes on the blocklist with the reason; the scan goes on with the next file. A file on the blocklist is not opened again until it has changed (its size or date, for a bundle those of the files in it) or the scan is asked to `retry`. The job says how many files it opened, how many plugins it found, how many files it blocked and how many it skipped, and it can be cancelled: what it had found is kept, and the file it was looking at is not blamed.

What the scans found, and the blocklist, is kept in `plugins.json` (since 2026-12-31 with each plugin's parameters in a file of its own in a folder `plugins` beside it: decision 0010) in a settings folder the app hands the engine (`--settings`; the app gives it a folder inside its own data folder). Without one it is forgotten when the engine ends. A plugin file that is no longer there is forgotten when the engine starts and before each scan. `plugin.list` hands out both lists, with or without a project.

**Where to look is the user's to say.** A scan runs what it finds. Without `folders` it searches the system's usual VST3 folders. With `folders` it is refused for anyone but the user: an agent does not choose where code is run from. The app's window may not name folders either, as with every place on the disk (section 7); a dialog for that is for the window's step.

**In the song.** The engine makes the plugin through Tracktion, gives it its state file, and it plays in its place among the bundled effects. Tracktion makes up for a plugin that is late, and keeps its delay when it is switched off, so switching one on or off is done where it stands, while the song plays. So is a change of its settings: other settings are loaded into the plugin that is there, and with null the ones it was made with, which the engine noted when it made it. Only which plugin it is, where it sits, and whether it is there at all build the song anew.

**When it is not there.** A plugin that no scan here has found, or that does not load, leaves its place: the sound passes unchanged, the transport's warnings name it with its track and its maker, and it stays in the project with its settings, untouched. The same plugin found under another path than on the computer the project comes from (the id holds the path) is taken by its name and its maker. When a scan finds something while the open project waits for a plugin, the song is built anew with it.

**Its own window.** `plugin.openWindow` opens and closes it; the window belongs to the engine's process, not to the app's window. Built anew, the song opens again the windows that were open.

**What a hand changes there** becomes a command of the user, `plugin.setState`, with a new state file: in the log, undone and redone like everything else. The engine notices by the plugin saying that something of it moved, while its window is open or was just closed; it then asks the plugin for its settings and holds them against what it last had. It looks when what was moved has been still for 0.4 seconds, after 1.5 seconds at the latest, when the window closes, and before every command, so that what the hand did comes before what is asked next and a conflict is seen as one. Settings the engine itself gave the plugin (an undo) are not taken for a hand: it notes what the plugin says it holds right after. A plugin that moves by itself with its window closed is not followed.

**Two commands SPEC's table does not have.** `plugin.setState` is how a window change gets into the log; without it such a change would be outside undo. `plugin.openWindow` is in SPEC's list of what the AI may do ("open its window"), named here. With `transport.setListening` (section 16) that is for the owner to say yes to.

What was checked, on Windows 11:

| What | How | Result |
| --- | --- | --- |
| A scan with a good plugin, one that dies and one that hangs | Three copies of the test plugin in one folder, 2 seconds allowed | 3 opened, 1 found, 2 on the blocklist with "stopped without a result" and "did not answer within 2 seconds"; the scan finishes; the engine's thread went on meanwhile and was told of the progress |
| The blocklist | The same scan again; one blocked file changed; `retry` | 1 opened and 2 skipped, in under 2 seconds; the changed one opened again and blocked again; all 3 opened |
| Kept between runs | A new engine with the same settings file; over the WebSocket a second run of the program | the plugin is listed and loads without a scan; a file that is gone is forgotten |
| Cancelled | A scan stopped while it looked at the one that hangs | over within 5 seconds as `cancelled`; the good one kept; nothing blocked |
| Heard | A tone through the plugin, rendered | half the level, to 1e-6; switched off, the full level, without building anew |
| Settings | A parameter moved as a hand would, window open | told once, with a file whose name and size fit; taken into the project it changes nothing in the engine; undo and redo set the plugin where it stands, and are not taken for a hand; built anew and in another engine it has them; a render, which makes its own plugin, has them |
| Not there | A project naming a plugin nobody scanned | the rest sounds to 1e-6, the warning names it, its window is refused with the reason; found by name and maker after a scan |
| Late | A copy of the plugin that is 480 samples late and says so, beside a track without it | in step to 1e-6, switched on and off |
| By command | Scan, list, insert, window, a hand, undo, redo, cancel, over the RPC layer and over the WebSocket | as above; the hand's change is `plugin.setState` from `user` in the log |

What this leaves:

- **Nobody has looked at a plugin's window.** The tests read that it is open, its size and its title.
- **In this step only the test plugin was loaded.** CHOW Tape Model, which the owner chose for trying a real one and which M2 loaded (decision 3), comes back in step E8, where its parameters get a profile. The usual plugin folders of this computer have not been scanned: the tests always name their own folder.
- **A scan opens every file that is not blocked, each time.** Skipping the ones that were found well and have not changed would make a second scan of many plugins quick. Not done.
- **A plugin that crashes while it plays takes the engine with it.** What happens then is step E9, section 20.
- **A change in a plugin's window that the plugin does not announce** (a few plugins say nothing when a preset is chosen) is seen when the window closes, not before.
- **M2's probes are still there.** `plugins.scan` and `probe.plugin.*`, which are not in the protocol, scan a path they are given and put one plugin on the probe's one track. They are what M2's tests and its agent run use, and only a client that holds the engine's token reaches them. They go when the agent gets its tools from the protocol (M5); until then the rule about who says where to look holds for the protocol's `plugin.scan` only.
- **State files are never removed.** Every change by hand leaves one, so that undo finds it. A way to clear out the ones no checkpoint or log line needs is not there yet.

## 19. Profiles: what a third-party plugin's parameters are

Step E8. SPEC section 7: a VST3 plugin's parameters go from 0 to 1 and are often poorly named, so for each plugin there is a profile, with the parameters' names, what the plugin shows for sampled values, and which of them matter. An agent uses a third-party plugin only if the user has switched it on for AI and a profile exists.

- **The profile is made by the scan.** The scanner process, which already opens each plugin file where a crash costs nothing, now also makes each plugin once and reads its parameters. A plugin that is found but can't be made goes on the blocklist with the plugin's own reason: before, that was only found out when it was put on a track.
- **What is read of a parameter:** the id the plugin gives it (`p` and the plugin's number, which a plugin keeps from version to version), its name and unit, whether it is a number, one of a few places (`choice`, up to 64) or a switch, its default, and the text the plugin shows: at eleven places from 0 to 1 for a number, at every place for the others. The unit is put behind the text where the plugin keeps it apart. The 2,080 parameters that JUCE's plugin wrapper adds for MIDI controllers are left out.
- **Which ones matter is a guess the user can change.** The engine's guess: what can be automated, not the plugin's own bypass, and the first 32 of those. `plugin.setProfile` changes it for one parameter or many, and says whether an agent may use the plugin at all. Both are the user's alone: from an agent it is refused. They are kept beside the scan's results and stay when the plugin is scanned again; only what differs from the guess is written down.
- **`plugin.getProfile`** gives a plugin's profile. It needs no project. It is what M8 hands out as a read-only tool (SPEC section 9).
- **An agent and a third-party plugin.** Without the user's word an agent can't put the plugin on a track, set its parameters or give it other settings, and `plugin.list` says for each plugin whether it may. With it, the agent sets the parameters that matter. A track marked "leave as is" is said before anything of the plugin is moved. Reading stays open.
- **`plugin.setParameters` on a third-party plugin** takes the profile's ids. A value is a number from 0 to 1, true or false for a switch, or **the text the plugin shows for the value that is wanted**: `"6.0 dB"`, `"440 Hz"`, `"Warm"`. For a text the engine asks the plugin first; where the plugin can't read its own text back, the engine looks for the stretch of values that shows that number and takes its middle. What the plugin has no place for is refused with what it does show: the two ends, or the words of a choice. All of them, or none.
- **What gets into the project is the plugin's settings, not the parameters.** The engine sets the plugin that is loaded, waits until the plugin has taken the change into its settings (it does with its next block of sound; half a second at most), writes them as a new state file and puts that into the project with `plugin.setState`, as the one who asked and with one line for each change (`"Drive: 6.0 dB"`) in the command's new field `changed`. So the log, undo and redo are the same as for a change made in the plugin's window, and the project has one way of keeping a third-party plugin, not two. What stood there already is no command.
- **`plugin.getParameters` on a third-party plugin** gives the parameters that matter (`profile`), where each stands (`values`) and what the plugin shows there (`shown`).
- **Automation of a third-party plugin's parameters stays refused.** A lane needs a value in a unit the project can keep; a place from 0 to 1 in somebody else's plugin is not one. Not in v1 unless the owner wants it.

**The two commands are new against SPEC's table** (`plugin.getProfile`, `plugin.setProfile`), as is the field `changed` on `plugin.setState`. SPEC names the profile and the switch, not their commands. The owner's to say, with the ones in section 18.

Measured on Windows 11:

| What | Result |
|---|---|
| The plan's check: **CHOW Tape Model**, as installed on this computer, scanned by its file | 54 parameters, 32 guessed to matter. In real units: Input Gain from "-30.00 dB" to "6.00 dB", Input Low Cut from "20.00 Hz" to "2.00 kHz", Compression Release from "10.00 ms" to "1.00 s", Dry/Wet in %, Tape Mode as six words. Set by text and read back: "-6.00 dB", "100 Hz", "250 ms", "NR4" and a switch each landed where asked, and the settings came back with the project |
| The test plugin: a unit beside the number, a unit that changes on the way up, a text the plugin can't read back, a choice, a switch | each set by its text and shown as asked |
| Drive set to "6.0 dB" by text, rendered | 6 dB louder, within 0.005 of full scale |
| An agent before the user's word: insert, set parameters, set state | each refused |
| What the user said, after the engine is started again and the plugin scanned again | still there |

The CHOW check is a test that runs only where it is asked for by name (`GK_CHOW_TAPE` names the plugin's file): the plugin is not in the repository and not on the build machines. It was run once, on the owner's computer, on 2026-12-29. Of the owner's plugins only this one was opened, by its file; the usual plugin folders have still not been scanned.

What this leaves:

- **A change is refused when no sound is running.** A plugin takes a host's change into its settings with its next block of sound. With an audio device that is always soon. Without one (a render-only engine), and once right after an offline render in a test, the half second passed: the parameters are put back and the command says so.
- **A text whose number does not rise or fall all the way** (a plugin that shows "950 Hz" and then "1.0 kHz") is found only if the plugin reads its own text back. CHOW Tape Model does. Otherwise the command is refused with the two ends, and a number from 0 to 1 still works.
- **"Program" is a parameter like the others** to a host. Setting it changes the whole preset. The guess leaves it alone only because it comes late in a plugin's list.
- **The guess is crude.** The first 32 that can be automated is not "the ones that matter". A better guess needs to know plugins; the user's switch is what holds.
- **Nothing in the window shows a profile yet.** That is the track detail and the settings, steps W5 and later.

## 20. A plugin that crashes while it plays

Step E9. SPEC section 7: if a plugin crashes during use, restart the engine, restore the project, bypass that plugin and tell the user which one it was, within 10 seconds. A third-party plugin runs inside the engine, so its crash is the engine's end. The app already starts the engine again and opens the project (M2). What was missing is knowing which plugin it was.

- **The engine writes down which plugin it is inside.** A small file in its settings folder, mapped into memory, has two bytes for each third-party plugin of the song. One is set before each of the plugin's blocks of sound and taken back after it, by a marker that stands before the plugin on its track and one that stands behind it: one store each on the audio thread, no file access, no lock. The other is set around every call into the plugin on the engine's own thread: making it, giving and reading its settings, its window, its parameters. When the engine dies, what was written is still in the file.
- **The app reads it, and only when the engine went by itself.** While the engine runs, a mark comes and goes a hundred times a second and says nothing. So the app waits up to half a second for the engine's program to have ended; if it has, it reads the marks. If only the connection went and the program is still there, the app ends it and blames nobody.
- **The new engine is told before it opens the project** (`engine.fell`, a call of the app, not a command of the protocol). As it opens the project it switches those plugins off, as a command of the user with the reason, so it is in the log and in the activity list. That happens before the song is made: no sound is asked of the plugin in between.
- **Switched off is not enough, so it is left out.** Tracktion still calls a plugin that is switched off (for its bypassed processing), and a plugin with a fault may fall there too. A plugin that fell is not made at all while it stays switched off: its place is empty, as for a plugin that is not on this computer, and the transport's warnings say why.
- **Switching it on again is the user's.** Then it is made and tried anew; if it falls again, the same happens again, and the app's limit on outages (five in a minute) ends a loop. From an agent, switching such a plugin on is refused.
- **The app says which one.** Its state names the plugins that fell, with their tracks, and a sentence for the window: `The engine stopped while it was running "X" on "Y". It was started again, and that plugin is switched off.`
- **The engine ends quietly.** On Windows it asks the system not to put a crash dialog on the screen: nobody is to click it away before the app can start the engine again.

Measured on Windows 11, with the test plugin under the name that makes it write where nothing is in its hundredth block:

| What | Result |
|---|---|
| From the engine going away to being ready again with the project open | 415 ms (the target is 10 seconds) |
| The plugin after that | switched off in the project by a command of the user with the reason; named, with its track, by the app; left out of the song, which plays on |
| Switched on again by the user | falls again, and is switched off again |
| Switched on by an agent | refused |

What this leaves:

- **Who is blamed is who the engine was inside, not who was at fault.** A plugin that spoils memory and lets the engine fall later, somewhere else, is not found this way. And if the engine falls for a reason of its own while a plugin's block is running on another thread, that plugin is switched off without having done anything; the sentence says "while it was running", which is what is known.
- **A fall in the plugin's own window** (a click in it, its timers) comes from the system's message loop, not from a call of ours, and is not marked. The engine comes back and the project opens; the plugin is not switched off and may fall again when its window is opened.
- **A plugin that hangs, and does not crash, hangs the engine.** Nothing notices that yet. A watchdog on the audio thread is not in SPEC and is not built.
- **256 plugins have a place in the file** in one run of the engine. Further ones are not marked.
- **The window does not show any of it yet.** The state carries it, and the frame shows the app's sentence as it shows any other message about the engine. A proper notice is SPEC's main-window state "a plugin crash", for the watching view (W steps).
- **On macOS and Linux it has not run on a computer of ours.** Linux runs it in CI.

## 21. A/B: two states of the project, switched while they play

SPEC section 9 asks to "switch between any two checkpoints during playback without a gap, at matched loudness". Step E10.

**Why it is not done by showing the other state.** Section 16 changes a level, a parameter or a lane where it stands, and builds the song anew for anything else: a new track, an effect put in, a clip moved. Two checkpoints can differ in all of that, and a build is a gap. So neither side is shown as a project.

**Each side is rendered once, and the two renders are played.** `transport.compare` takes two sides, each a checkpoint or `null` for the project as it is now. The engine works out each state from the command log (as `history.restore` does, without changing anything), renders each as an export would (the whole length, floating point, the project's sample rate) into `cache/compare/` in the project folder, and tells how far it is as a job of the kind `compare`. When both are there, what plays is those two files from the start, each on a track of its own under a master that does nothing, from the place playback stood at. One is heard, the other is turned all the way down. Both play all the time, so the side that is not heard is always in step.

**A switch is the two levels crossing over.** `transport.hear` with `a` or `b` turns the one down and the other up, in place, by the same way a track's level is changed: Tracktion's ramp of 50 ms. It is a crossfade, not a cut. With `project` the comparison ends and the project plays again.

**Equally loud.** Each render is measured once: its K-weighted power for every tenth of a second (ITU-R BS.1770-4: the two filters, blocks of 0.4 seconds, the gates at -70 LUFS and at 10 LU under the mean). The loudness of any stretch comes from those numbers without reading the sound again, so it is the loudness of the loop when there is one and is measured anew when the loop changes. The louder side is turned down to the quieter one. Never up: a side that is turned up could clip, and louder is what must not win. A side that is silent over the stretch can't be measured: then neither is turned down, and `matched` says so. This is the plain measure the plan's choice 7 names; M5 brings the tested one, and with it short-term loudness, range and true peak.

**What it is not.** Not part of the project: nothing of it is saved, logged or undone. A change to the project ends it, since one of its sides may be "the project as it is now", and that is then no longer true. Another project ends it. `Transport.comparing` says what is on.

### What was measured

| What | How | Result on Windows 11 |
|---|---|---|
| The loudness measure | The first five signals of EBU Tech 3341's minimum requirements, made as that document describes them; the same at 44.1, 88.2 and 96 kHz; a single channel; the weighting at 40 Hz and 10 kHz | each within 0.1 LU of what it has to read |
| Equally loud | A low tone 12 dB down against the same tone at full level with a second tone and an equaliser. Each side rendered, then the last second of what was played measured | rendered at -24.72 and -11.72 LUFS; played at -27.734 and -27.734 (one channel of the two, so 3 dB under) |
| No click | Twenty switches while it plays; the biggest step between two samples, against what the two sides make by themselves | 0.00564, and the steeper side by itself makes 0.00564. At once it could be the distance between the two, up to 0.147 |
| No gap | The same twenty switches: the place against the clock, and the sound in pieces of 10 ms | played on as far as the clock went; the quietest piece at 0.0418 against 0.0457 for the loudest |
| Heard at once | The tone that only side b has, 100 to 140 ms after the switch | all of it there |
| With a loop | The loudness is that of the loop; without one, of all of it | as said |
| Ended | By hand, by a change to the project, by another project, by another comparison, cancelled while it renders | the project plays again; the job says cancelled; the renders are removed |
| Over the WebSocket | The real engine: a checkpoint 20 dB down against the project as it is now, on the meter | both sides at the quiet level; ended, the project at its full level |

### What this leaves

- **Starting and ending a comparison build the song anew**: a gap of the kind section 16 describes, once on the way in and once on the way out. The switches in between have none.
- **The renders take as long as an export does, twice.** The project plays on meanwhile. They are made again for every comparison, also of the same two checkpoints.
- **Solo and mute for listening are not heard in a comparison.** They are kept and come back when it ends. To compare one track before and after, it would have to be rendered alone: not done.
- **The meter shows what plays**: the side that is heard, turned down. The levels of single tracks, when the track detail brings them (W5), have no meaning while a comparison is on.
- **A loop shorter than 0.4 seconds** is too short for a loudness: all of it is measured instead.
- **A render that could not be removed** because it was still held open for playing stays in `cache/compare/` until the next comparison clears the folder. On Windows that happens.
- **Two commands that SPEC section 6 does not list**: `transport.compare` and `transport.hear`. The spec asks for the behaviour and names no command for it. **Yours to say**, with the others of this record.
- **Nobody has listened to a switch.** The numbers say no click and the same loudness. Whether 50 ms is the right length for the crossfade is for the owner's ears.

## 22. The components, as React

Step W2. The components of `docs/design.md` section 6 are React components in `packages/design/src/components.tsx`: 36 of them, from `Icon` and `Button` to `Task` and `Note`.

**A component is its drawing.** `docs/identity.html` is drawn by `scripts/identity`, and its section 6 shows every component in every state. A React component gives the same elements, the same classes and the same words as the script that draws it, and takes its looks from the same styles: `packages/design/components.css` is written by the same build from the same rules (`npm run build:identity`), and `npm run check` fails when it is stale. So there is one set of styles, and no second hand that copies a look.

**Three checks hold them together**, in `packages/design/test`:

| Check | What it holds |
| --- | --- |
| The markup | The React gallery (`src/gallery.tsx`) has the drawn gallery's 17 groups and 99 cells, in order. For 90 of them, what React gives is the drawing's markup: every element, class, attribute and word. |
| The picture | Both galleries are put on a page in the app's own browser (Electron, through Playwright), and each group is held against its drawing pixel for pixel. Allowed: 2 of 255 in a colour, which is the browser's own rounding at the edge of a letter (measured: now and then 4 pixels of 390 000 differ by 1). |
| The kept screenshots | `packages/design/screenshots/<system>/` has one picture of each group. The test holds the page against them. Another computer smooths letters a little differently, so 0.2 % of the pixels may differ by more than 40 of 255. `GK_UPDATE_SHOTS=1 npm test` writes them anew; a changed look then shows as changed pictures in the pull request. |

The 9 cells that are not held are named in the test, each with the step that brings it: the clip, the automation and the timeline are drawn on a canvas (W4), and the two graphs in a device card come with the track detail (W5).

**What the components add: they can be worked.** A drawing has no pointer and no keyboard, so the drawings show "hover" and "focus" as states of their own (`is-hover`, `is-focus`). The build writes each such rule once more for `:hover` and `:focus-visible`, so the real states look as the drawn ones. A part that is given something to do can be reached with Tab and pressed with Enter or Space; one that is "not now" can't be reached and does nothing. A press belongs to the part itself: solo on a track does not also select the track. An input that is typed in is a real text field inside the drawn box. All of it is tried on the same page, under "Try them", by click and by key.

- **No `<button>`.** The drawings use `span role="button"`, and so do the components, since the pictures are held to the pixel. The price is that Enter and Space are handled by hand. A screen reader is told the same either way.
- **The signs carry no style of their own on a page.** The files of the "changing now" and "to come" signs have their two colours as a style on the shape, so that a file is right by itself. The app's page takes styles from its style sheets only (its Content-Security-Policy), and refused them: the signs lost their colours. The picture check found it. On a page they now get the colours by class, in the drawings too.
- **No colour and no size but the tokens.** `npm run check` reads the React code for it. The components get all of them from the style sheet; the gallery page lays its cells out with the widths the drawn gallery has.
- **To look at them:** `npm run gallery` builds the page and opens it.
- **Not done here:** selecting a track by keyboard (it comes with the track list, W4, as a list worked by the arrow keys), and a select's list of options (it comes with the first screen that needs one, W7).
- **The Windows screenshots are for the owner to approve**; they are from this PC. The Linux ones are made in CI. None exists for macOS.

## 23. The top bar

Step W3. The window's frame is now the drawn one (`.w-main` and its panels, from `packages/design/components.css`), and its top bar is the drawn top bar with the engine behind it.

**Two halves.** `TopBar` in `packages/design/src/window.tsx` shows what it is given and says what was pressed. It is held against the drawn top bar in all six scenes of `docs/identity.html`, at both sizes, by its markup. `apps/desktop/src/window/TopBar.tsx` gives it the project, the place and the level from the store, and turns a press into a command. The parts of the window that follow (timeline, track detail, activity list) are built the same way.

**What a press does**

| Press | What the engine is asked |
| --- | --- |
| Play | `transport.play`, from where playback stands. At the end of the song: from the start. |
| Stop | `transport.stop`. Pressed where playback already stands: `transport.seek` to the start. |
| Loop | `transport.setLoop` with the section playback stands in, from its first bar to the bar after its last. Outside every section, or in a song without sections: the whole song. Pressed while a loop is on: the loop is taken away. |
| Space | Play or stop, wherever the pointer is, unless a part that takes keys of its own has the focus. |

The timeline can't be dragged in, since the app has no editing by hand (SPEC section 2), so the Loop button has to choose its stretch itself. A button with nothing to do is "not now": Play in a song with nothing in it, all three while the engine is away.

**Loudness, until milestone 5.** The plan leaves measuring (loudness, true peak) to M5. Until then the top bar shows what is at hand, and says what is not there:

- **The meter** shows the level of what plays, the louder of left and right, 20 times a second: 60 dB from end to end, amber above −12 dB. Its last step turns red when a level reaches full scale, and stays red until playback is started again.
- **The number beside it** is the highest level since playback started, in dB, where the drawing has the true peak in dBTP. It stays to be read after a stop. Its tooltip says what it is.
- **LUFS shows a dash**, with "Not measured yet" as its tooltip. The target mark on the meter comes with the loudness it belongs to.

**The meter reads what goes out.** It sat among the master's plugins, and Tracktion puts the master's own volume, pan and mute after them: a master turned down by 12 dB read 12 dB too high. The engine now puts those on top of what it measured. Tested in the engine (volume, pan, mute) and through the window (12 dB down shows 12 dB less).

**The stages stand still**: all four "to come", until the AI runs (M6). The mark's late square lights up with the first of them.

**A refusal is shown**, in the engine's words, as a toast over the lower left of the timeline, for 8 seconds or until closed. The store keeps it; it goes when the next thing asked for goes through.

- **A tempo is written "104 bpm"**, as the drawings have it; before, the frame wrote "BPM".
- **The time signature is not in the top bar**: the drawing has none there. It comes back with the timeline's ruler (W4).
- **Pictures of the window are kept** like those of the components: `apps/desktop/screenshots/<system>/top-bar.png` and `window.png`, with the real engine behind them. In the tests the page is given 1280 by 800 whatever the screen is, since a build machine's screen is smaller than the smallest window the design is drawn for.
- **Not done:** a loop of bars of one's own choosing. It needs a way to choose bars in the timeline that is not a drag; **yours to say** whether a click on a section in the ruler should loop it (W4 could bring that).

## 24. The timeline

Step W4. The lanes are now the drawn timeline, painted from the project the engine has, with the track names and their switches beside it.

**A canvas, and it is the drawing.** `packages/design/src/timeline/paint.ts` paints a scene (sections, rows of clips, curves, the loop, the playhead) on a 2D canvas, shape for shape as `scripts/identity/timeline.mjs` draws it in SVG: a clip's body, its waveform in columns 2 pixels wide whose heights go in steps of 2 pixels, a dashed edge on a track that is left as is, a dotted line every few bars. The gallery's seven cells for clips and the timeline are now this painter, and the test of the gallery page holds each against its drawing in the browser the app has. A canvas and SVG are two painters: measured, 54 of the timeline's 763 059 pixels differ by more than 48 of 255, none of the clips'. The test allows 1 pixel in 2 000.

**Only what is in view is painted**, the whole picture each time: a waveform is one path of the columns that can be seen. Columns count from their clip's own edge, so a waveform does not shimmer as it scrolls.

**Measured** (the plan asks for 60 pictures a second while a 32-track song is scrolled and zoomed): on the owner's Windows PC, with a made-up song of 32 tracks, 92 bars and over 200 clips, zooming and scrolling for 360 frames in a row: a picture in every frame, a frame every 6.9 ms (the screen shows 144 a second), none late; painting one takes 1.1 ms, at most 4.2 ms. The test fails where painting takes over 8 ms, and on a person's computer where a frame takes over 17.5 ms; on a build machine, which has no graphics card, only the painting is held. Not measured: a screen with more than one picture pixel to a page pixel.

**Waveforms come from the engine.** New command **`asset.getPeaks { assetId }`**, not in SPEC's table (the plan left it open: **yours to say**): the highest level of every fiftieth of a second of an audio file, left and right together, one byte each, as base64. The engine makes an outline on a thread of its own, one file after the other, and keeps it in the project's `cache/peaks/` (written under another name first, so a kept file is always a whole one; a file that is cut short or is something else is made anew). Asking for one that is not there says `ready: false` at once and starts it; the window asks again. Ten minutes at 96 kHz: asked for in 0.1 ms, made in 0.6 s. The window asks for an outline when its clip is first painted, and keeps each at every halving, so the highest level of any stretch takes a handful of steps.

**What a row shows**

| | |
| --- | --- |
| A clip | Its stretch of the file, with the clip's gain. Where it lies comes from the same sums as the engine's (`ClipTime`): plain, a time ratio, or markers through the tempo map. A test holds the window's sums against what the engine answers. |
| A bus, a return, the master | One waveform: the sum of what plays into it, each source with its track's volume (and a send's level), added by power. An outline, not a measurement: effects, pans and automation are not in it. |
| A curve | One to a row: the track's level if it is automated, else its pan, else a send, else the first automated parameter. A level in dB is drawn from 60 under to 6 over, a pan from left to right, a parameter over the stretch of its own values. The track's detail (W5) names them all. |
| The colour | The project keeps `#rrggbb` or nothing. The window shows the nearest of the twelve track colours, a grey or no colour as the neutral: the rule of `scripts/tracks/nearest.mjs`, held against it by a test. |
| The song's length | To the end of the last clip or section, in whole bars, and never less than 32 bars, so that a new project is not a blank. |

**What the hand does**

| | |
| --- | --- |
| Click, in the ruler or the lanes | `transport.seek` to that place. |
| Wheel | Up and down through the tracks; sideways, or with Shift, through the song; with Ctrl, in and out about the pointer. No further in than a beat 96 pixels wide, no further out than the whole song. |
| Keys, with the timeline in focus | Left and Right: a bar back or on. Home, End: the song's ends. `+`, `−`: in and out about the playhead; `0`: the whole song. Space plays, as everywhere. |
| S, M on a track | `transport.setListening`: for listening only, never in the project. |
| The switch on a track | `track.setLocked`: "leave as is". |
| A track's name | Picks the track (only the window knows it); the detail panel shows it (section 25). |

While it plays, the playhead goes on between the engine's 20 frames a second, by at most a tenth of a second, and a playhead that leaves the picture takes the picture along, unless the wheel was used in the last 2.5 seconds.

**Two presses in a row.** The engine takes a moment to make what is heard anew after a solo or a mute, and a second press could come before it had answered the first: the second then took the first back. Found by the test. Now the presses add up in the window, the buttons show the sum at once, and the engine is sent the sum as it stands each time it is free.

- **"Follow AI" is "not now"** until there is an AI to follow (M6); its brackets and "measuring" are painted by the painter and shown in the gallery, but the app never asks for them yet.
- **The master's S can't be pressed**: the engine refuses a solo of the master, which is everything. It is still drawn as the design has it. **Yours to say** whether it should go from the drawing or be shown as "not now".
- **A mute that is part of the mix** (`track.setMute`) is not the M button and shows nowhere in the timeline; the track's detail says it (section 25).
- **The meters on the track names** of the large window need a level for each track, which the engine's meter frame does not carry. They are left out until it does (M5, with the other measurements).
- **The time signature** is not written in the ruler after all: the drawing has no place for it. The bars follow it.
- **Not done:** a loop by a click on a section (still yours to say, section 23). Picking a track by the keys came with the detail panel (section 25).
- **Kept pictures** of each gallery group are now taken with the group alone on the page: a group that ends between two pixels moved every later one by a part of a pixel. All 17 were written anew; `apps/desktop/screenshots/win32/` has `timeline.png` and `timeline-near.png` beside the window's.

## 25. The track detail

The panel under the timeline shows the picked track: a card for each of its effects in the order the sound passes through them, and one for the track's levels. Everything in it is read: the AI sets the values, the user reads them. Step W5 of the plan.

**The graphs are components now**, and with them every cell of the drawn gallery is a React component: `EqGraph` and `SpectrumGraph` (`packages/design/src/graphs.tsx`) give the markup of their drawings and are held against them, as is the detail panel of five drawn scenes at both sizes. They show numbers they are given. The spectrum has nothing to show in the app until the measurements of M5 (plan, choice 8).

**The EQ's curve is worked out in the window**, from the EQ's values and the project's sample rate, with the same filters the engine's EQ is made of (`apps/desktop/src/window/detail/eq.ts`). No command hands the curve out, and none is added for it. That the two are one curve is held by a table, `engine/tests/eq_curves.json`: twelve settings at 25 frequencies each, written from the window's working out and read by the engine's tests, which hold the engine's curve against it to a millionth of a dB. The engine's tests already hold its curve against the sound. So the picture is the curve of what is heard.

**What a card says:**

| | |
| --- | --- |
| EQ | The curve, and a row for each thing that does something: the high-pass, each band that is on with a gain, the low-pass, the output gain. A band that is off, or on without gain, changes nothing and is not said. With one row it is the drawn card, the row under the curve; with more, the rows stand beside it. |
| Every other bundled effect | A row for each value, with its unit, named as the protocol names it. Values behind a switch of their own are one row: "Mono below: off", or "150 Hz". A delay says its note or its time, whichever it goes by. |
| A value a lane moves | From where to where: "−4.0 to −1.5 dB". |
| A third-party plugin | Who made it, and what the plugin itself shows for the parameters of its profile that matter (`plugin.getParameters`, asked again after each change to the project). A button opens its own window. |
| Bypassed | The mark, and no values. |
| Not installed | A plugin the engine has not found on this computer (`plugin.list`): the mark, and that its settings are kept. |
| Stopped working | A plugin that stopped the engine and is still switched off: the mark, and "Try it again", which switches it on (`plugin.bypass`, as the user). |
| Levels | Volume, pan, each send; a mute in the mix when it is on. For the master: the level of the mix while it plays. |

**Where this goes beyond the drawings**, with the design's own parts and tokens:

- **More values than a card is high stand in columns** (six to a column). The drawn cards have at most five rows; a compressor has eight values.
- **More cards than the panel is wide: the row scrolls**, by the wheel or a thin scrollbar in the design's line colour, and no card gets narrower than what it says. A vocal with an EQ and two more effects is already wider than the small window.
- **With no track picked** the panel says so with the design's empty state.

**Yours to say** whether these three are as you want them.

**Up, Down and Escape** in the timeline pick the track above or below, or none, and bring the picked one into the picture: a track can now be picked without a mouse.

**What the cards do not say:**

- **"Bypassed by you at 14:40. The AI leaves a bypassed device alone."** The drawing says who and when, and that the AI leaves it alone. The engine has no such rule: an agent may switch a bundled effect on again. The card says only "Bypassed. Its settings are kept." **Yours to say** whether the rule should be made (it would be a change to the command layer).
- **A track's own level** ("Peak now" and the meter) and **how far a compressor or the limiter turns down** ("Reducing"): the engine measures the mix and nothing else yet. They come with the measurements of M5.
- **"Clip gain", takes and "Changed in Mix · 2 edits"** of the drawn scenes belong to the AI's stages (M6).
- **The window can't switch an effect off**, or on again but for one that stopped the engine: the design has no control for it, and the spec asks before any control for editing by hand is added.
- **An automated band of the EQ** is drawn where its values stand in the project, not where the lane has it at the playhead.

**Found on the way:** the gallery took the curves of its two new cells from the drawing script, which reads files, and the app's page then loaded nothing at all. The app's tests said so at once. The curves of the pictures are now in a module of their own (`scripts/identity/curves.mjs`).

**The app's tests keep what is the app's in a folder of their own** from here on (`--user-data-dir`): the engine's list of plugins there is the test's and not the person's. Until now a test started the app on the person's own folder, where the engine made its file of marks and would have read the person's list of plugins.

## 26. The activity list and A/B

The panel on the right now has the list of what was done to the project, and the detail panel shows two versions side by side while they are compared. Step W6 of the plan.

**The list is the project's command log, in words.** Each step that changed the project is one item, the newest at the bottom: who and what ("Guitar · EQ", "You · Lead vocal · mute"), the reason its sender gave, what it set, and the time of day. Checkpoints, undo and redo are not items: they are what the items' states and links come from. The words are made by one function without a page (`apps/desktop/src/window/activity/items.ts`), which names things by the project as it is now. What is no longer there is "A track".

**What the engine's log says more of, for this** (`history.list`, no new command):

| | |
| --- | --- |
| `undone` | Now true for every step that is not in effect. Before, it went back to false once a taken-back step could no longer be brought forward, which read as "in effect". |
| `redoable` | Whether a redo can still bring the step forward. |
| `ids` | The ids of what the command named or made. |
| `commands` | For a batch: the commands inside it. |
| `step` | For an undo or redo: the step it took back or brought forward. |
| `detail: true` | Asked for by the window only: each entry then has `params`, what was asked for, and `was`, the plain values the step put something else in place of. Without it the list is as short as before, which is what an AI that reads it pays for. Very long `params`, such as the whole state of a plugin, are left out. |

**The third line of an item says what the step set**, and from what where the log leaves no doubt: "Volume −6.5 to −3.0 dB". The value from before is said when the step set that kind of value once. A batch that sets the volume of two tracks says both new values and neither old one, because the log's places are places in the project as it was then, and the window does not replay the log to find out which is which. **The spec asks for the measured effect here** ("Overlap 2–4 kHz 0.62 to 0.41"). That comes with the measurements of M5; until then the line says what was set.

**Undo from the list takes back that step and every step after it**, so that the project is as it was before the step: "Undo" on the latest step in effect, "Undo to here" on an older one. "Redo" and "Redo to here" bring them forward again, the one taken back last first, until something else is done. The engine takes back one step at a time, the latest first, and the window asks it as often as needed. **Taking back one step in the middle and keeping the later ones is not there:** a later step may stand on the earlier one, and the engine has no rule for that. **Yours to say** if it is wanted: it would be a change to the command layer.

**"Show" picks the track** the step was done to, which brings it into the picture in the timeline and into the detail panel. Of a step on several tracks, the first.

**The agent panel is the drawn one** (`Agent` in `packages/design/src/window.tsx`, held against all six drawn scenes at both sizes), with what M4 has to put in it:

- **The brief** of the project, or that there is none yet.
- **A plugin that stopped the engine** and is still switched off: the drawn banner with "Try it again" and "Keep it bypassed". The second puts the banner away; the plugin's card still says what happened.
- **The stream** scrolls when there is more than fits, and stays at its newest item unless one has scrolled up to read. What the engine has to say (a problem with the sound device, a clip that can't be heard) stands there under the name "The engine", where the AI's words will stand.
- **The foot** has the engine's state and "Compare A/B". **There is nowhere to write**: there is no AI in the app to write to until M6, and a field that does nothing would be a lie. The buttons of a run (Start mix, Stop, Approve) come with the runs.

**A/B takes the detail panel's place while a comparison is on**, whoever started it: the window's button, or another client of the engine. It shows what `transport.compare` and `transport.hear` give (section 21):

- **A and B**, each with the version it is, its measured loudness, and what it is turned down by. The one that is heard says "playing".
- **The line on top**: "Matched loudness · B played 3.7 dB quieter", "both are equally loud" when they differ by less than can be written, "Not matched · one of them is silent" as a warning, and while the two are being rendered how far that is.
- **A click on A or B, or the A and B keys**, switches sides. "Close" ends it, and so does any change to the project, as the engine has it.
- **"Compare A/B"** starts with the latest checkpoint as A and the project as it is as B. Without a checkpoint the button is "not now" and says why.
- **What changed**: how many steps in effect lie between the two versions and how many tracks they name, from the log the window holds (its newest 200 entries), and over which stretch the loudness was measured.

**Where this goes beyond the drawings or falls short of them:**

- **The choice of a version opens the system's own list.** The closed field is the drawn one; the design has no drawing of an open list yet, so the system's own is laid over it, which also gives it the keyboard. **Yours to say** whether a list of our own should be drawn.
- **Range, true peak, the spectrum of A against B, "Vocal overlap"** of the drawn comparison are measurements: M5.
- **The window can't make a checkpoint.** The AI makes them (and a script, in M4's check). A button for it is not in the design.
- **Items are "Kept" or "Reverted".** "Working", "Waiting" and "Failed" belong to an AI that is at work: M6.

**The app's tests can act as the AI.** Started with `GK_TEST_DOOR=1`, the app's main process has one function that sends a command to its engine with the sender and the reason the test gives. The page cannot reach it; a test reaches it through Playwright, which started the app. It takes no places on the disk. Without it every command a test sent came from the window and was the user's, and the list could not be shown with reasons.

**Found on the way:**

- **"A played 0.0 dB quieter"**: two versions that differ by a hundredth of a dB. Now "both are equally loud".
- **The project's count of log entries (`seq`) never goes back**, like its revision: a test that held the project after an undo against the project before the step has to leave both out.

**Pictures that show a time of day** are taken with every time written as "14:31", so that they are the same at any hour.

## 27. Open, import, import report, export

The window now gets into a project and out of it by itself. Step W7 of the plan. Before it, a project could only be named when the app was started.

**The main process keeps the way, and the page shows it** (`apps/desktop/src/flow.ts`). Which page is shown, what was picked, what was found in it and how far an import is are kept in the main process and told to the page whole. The page sends back what was pressed, as one of a fixed list of actions (`flow-view.ts`), and none of them holds a place on the disk: every folder comes from the system's own dialog, shown by the main process. This keeps choice 4 of the plan as it was: the page names no places. A place the page is *shown* (the folder it is importing from, the file an export wrote) is text to read.

**The pages are the drawn ones**, put together from the drawn components: welcome, the table to check, importing, the import report and export (`packages/design/src/screens.tsx` has the frame, held against the drawings; `apps/desktop/src/window/pages/` has the pages). What the drawings show and the app can't do yet is left out and not shown as if it were there:

| Drawn | In the app now |
| --- | --- |
| "Claude Code · signed in", Settings | Not there: Claude comes in M6, and there is no settings page yet. |
| Recent: "Where it stands" | Not there: stages come with the AI. The list has name, what it was made from, and when it was last open. |
| The steps Open, Check, Brief, Run | Shown as drawn. Brief and Run are never reached yet: after the report comes the main window. |
| Check table for an Ableton project | Not there yet, though SPEC section 2 has it for both. A Set's tracks come in as they are named, and the import report says what came of each; the table is for a folder of files, where the names have to be read. |
| Per sample: "Point to a folder", "Leave it out" | One "Point to a folder" for all of them. What stays missing is left out and reported. |
| Export: stems, FLAC, "The master, measured" | Not there: the engine writes the whole mix as WAV (`render.export`), and measurements are M5. The page says "Stems come later." |
| Report: "Save a copy" | Not there. The report is kept with the project and can be read again. |

**Four things are new against the drawings**, each because the drawn window had no place for it:

- **A menu of the system's**, "File": "Open or import…" (back to the welcome page), "Import report", "Export…". The drawn main window has no control that leads to any of the three, and adding one would change the approved top bar. A menu changes nothing that is drawn. **Yours to say** whether it stays a menu.
- **"Open another project"** under the list of recent ones: a project that is not on the list has to be reachable.
- **"Back to (project)"** in the bar of the welcome page, while a project is open.
- **A "Set" field** on the importing page when the folder holds several Live Sets. The one saved last is read first.

**A folder of files goes through the table to check** before anything is made: each part with its role, how many recordings it has and which is used, where it is from, and the sets it is in. A part whose name did not say what it is has to be given a role or left out before "Import" can be pressed, as drawn. The roles are the ones the names are read for, and "other". The tempo is typed there too (120 until then), since audio files do not say theirs.

**An import goes on past what the engine can't take.** For files this is new (`runFileImport`): the files are brought in first, one that can't be read as audio is left out and listed, a part none of whose files could be read is left out as a whole, and the rest is made. Before, one bad file stopped the batch it was in. It writes an import report as the Set import does, so both end on the same page. If an import stops on the way for another reason (the engine went away), the page says why and where the half-made project is; it is not deleted.

**New projects are made in "Groovekeeper" in the person's documents**, each in a folder named after the song, with a number if the name is taken. SPEC section 2 says everything is copied into a new project and not where. Whoever starts the app can name another folder (`GK_PROJECTS_DIR`), which the tests do: no test writes into the person's documents. **Yours to say** if the place should be asked for instead.

**An export never writes over a file.** In a picked folder the file is "(song) - master.wav", or "(song) - master 2.wav" if that is there. Without a picked folder it goes to the project's own folder of exports, where the engine names it.

**What was open before** is kept in the app's own data folder (`recent.json`), twelve at most. The page is told their names and not where they are. One that is no longer there is taken off the list when it is pressed.

**Dropping on the window** is taken by the welcome page: a project folder, an Ableton project folder, a Live Set, a folder of recordings, or audio files. The places of dropped files are read by the preload script and sent to the main process without the page seeing them; a file the page makes up itself has no place. **What happens to a list of dropped places is tested; the dropping itself is not**, since a test can't drop a file of the system on the window.

## 28. The check: a script builds a mix while the window follows

SPEC section 15 gives M4 one check: "a scripted list of commands builds a mix live on screen". Step X of the plan.

**The script is a list** (`apps/desktop/test/mix-script.ts`): 31 commands, each with the reason its sender gives, and between them what a person at the window does (starts the song, clicks a track's name, stops it). It gives every id itself, so it reads from top to bottom without knowing what the engine answered. From an empty project with six made-up recordings in it, it makes three sections, six tracks with twenty clips, a drum bus and a room, a balance, an EQ and a compressor on the voice, sends, a rise of the voice for the chorus, an EQ on the bass, a bus compressor, a limiter and a checkpoint.

**It is sent as the AI will send it**: through the door the app opens for its tests (section 26), as source "agent" with a run and a reason. The recordings are in the project before it starts, because bringing a file in names a place on the disk, and that is not for a command from outside the app.

**What the test holds the window to** (`mix.test.ts`), step by step: after each command the window is at the revision the engine answered with; a new track is in the list of names; the curve of the voice's EQ is another after each of its three steps; the song is still playing after every change made while it plays, and its playhead has moved on. At the end: the tracks in order, the voice's cards and values in the detail panel, one item in the list of what was done for each step with its reason, the project in the engine as the script describes it, and the whole window against a kept picture (`mix.png`; the loudness in the top bar is covered, since it is what was heard on the way).

**It is filmed.** Playwright records the window while the script runs (`apps/desktop/out/video/<system>/mix.webm`, about 17 seconds, with three stills beside it). In CI the film is kept with the screenshots. Playwright records with an ffmpeg build of its own, fetched by its own installer; no browser is fetched.

**To watch it live**: `npm run demo:mix` runs the same test with two seconds for each step and leaves the window open for a minute. Nothing is heard: it plays on the clock, as every test does.

**What it does not show.** There is no AI in it: the "AI" is the script. Nothing is heard, so it says nothing of how the mix sounds, and the made-up recordings are tones. The film is of the page: the system's own frame, menu and dialogs are not in it.

## 29. Settings: the plugins and the sound output

Choice 9 of the plan: "Settings come with what they set: audio device and plugins in M4, Claude in M6, MCP in M8." The page is drawn in `docs/identity.html` with all four. It is built with the two that have something to set today, and the other two are not shown as if they were there. It opens from the welcome page and from the menu (File, Settings), and closes back to where it was opened from.

**Plugins.** The list is what the scans found, what they blocked, and what the open project uses that no scan has found here ("Not installed"). "Scan for plugins" searches the system's usual VST3 folders, which the engine knows; the page never names a folder. While a scan runs the button stops it, and what was found up to then is kept. A blocked file has "Try it again", which looks at that one file again. A plugin that was found has the switch "The AI may use it": off until the user turns it on, as the engine has had it since E7. Beside a plugin that is on, the page says how many of its settings the AI is shown.

- **Where a scan looks can be said by whoever starts the app**, with `GK_PLUGIN_FOLDERS` (a list of places, as `PATH` is one). The tests use it: a test never scans the system's own folders, where the plugins of whoever owns the computer are. The page says so when it is set.
- **There is no page to choose which settings of a plugin matter.** The engine decides that when it scans, and `plugin.setProfile` can change it. The drawing's "Make a profile" has no button for that reason: every plugin that was found has a profile.

**The sound output** has three commands, which are new against SPEC's table: `audio.getDevices`, `audio.setDevice` and `audio.testTone`. They are about the computer and not about a project: nothing of them is in a project file, none of them changes a project or makes a step in the log, and only the user may choose an output or play the tone (an agent may read what there is). The choice is written down beside the list of plugins (`audio.json` in the engine's settings folder) and opened again at the next start. If the output that was written down is not there that day, the system's default is opened and the file is left as it is, so that the choice holds again when the output is back. If an output that is asked for does not open, the one that was open is opened again.

- **A rate or a buffer the output does not have becomes the nearest it has**, and the answer says what is in use. JUCE does it that way, and the page only offers what the output says it has.
- **No input is opened.** Nothing is recorded in v1, and an open input would light the microphone's lamp for nothing.
- **The engine's hello still says which output it started on.** The settings page asks `audio.getDevices`, which is what holds after a change.

**What is tested.** With the real engine on a clock: the commands' answers, who may ask, what the schema refuses. In the real window: the scan of a made-up folder with one plugin and one file that is none, the switch with mouse and keyboard, "Try it again", the way there and back, and that no place on the disk is in the page. The page against three kept pictures, one of them with made-up outputs shown to the page.

**What is not tested: the sound output with a sound card.** The computer this was built on showed the engine no output it could open during this work, and the machines of CI have none. The test for it is written and passes over what it can't do there. So nobody has seen a real output chosen, heard the tone, or heard playback go on after a change. That is for the owner, at a computer with its sound card connected.

## 30. What is not done, and what needs a person

- **Nobody has watched the film or the script running.** The test reads the window at each step. Whether it reads as a mix being built is for the owner's eyes: that is M4's check, on Windows.

- **Nobody has dropped a file on the window**, and nobody has used the system's dialogs or the menu by hand: the tests answer the dialog themselves and choose the menu's items by their ids.
- **Reading a large Live Set, or listing a large folder, holds the main process** while it runs: the window does not answer for that moment. Measured on nothing large yet.
- **The sound output was never chosen on a real sound card**, and the test tone was never heard (section 29).
- **The settings have no Claude and no MCP yet** (they come with M6 and M8), and no page for which of a plugin's settings matter.

- **Nobody has listened to it.** The numbers say the EQ does what its curve says. Whether it sounds right is for the owner's ears.
- **Nobody has listened to a change while the song plays.** The numbers say no gap and no click (section 16). Whether twenty commands in a row sound like a hand on the desk is for the owner's ears.
- **Linux runs the same tests in CI; macOS does not since 2026-12-29**, when the owner had it switched off until further word. The EQ (step E1) passed there before that. Nothing later has run on macOS. Nobody has heard either system.
- **A look at the frame.** The tests read sizes, fonts and words off the window. Whether it looks as the design means it to is for the owner's eyes, on each system.
- **The compressor has no filter on what it listens to**, and only the compressor can listen to another track. The gate and the de-esser listen to their own.
- **None of the dynamics effects looks ahead.** The first wave of a sudden sound gets through a compressor before it has reacted, and a gate lets a sound in over its attack time. Looking ahead costs a delay that every other track must be given too. The limiter (section 13) does it, and shows that the delay is made up for; the compressors and the gate could be given the same if listening says they need it.
- **Nobody has listened to the saturation or the limiter either.** What the limiter does to low notes is a thing to listen for: under about 100 Hz its 5 ms can't hold one gain across a whole wave, and a short release then bends the wave.
- **Nobody has listened to the reverb or the delay.** A reverb is judged by ear more than any other effect here: the numbers say how long it rings, not whether one wants to hear it.
- **The delay learns the tempo map when the song is built.** A change of tempo builds the song anew (section 16), so it always has the right one.
- **The limiter shows nothing yet.** How far it turns down is not sent to the window; that comes with the meters of M5.
- **Nobody has listened to automation.** The numbers say each value is on its sample. Whether a fade sounds like a fade is quickly heard.
- **A late effect and what the user hears while playing.** In a render, Tracktion makes up for an effect's lateness, and the tests show it to the sample. While playing it does the same in its graph, but nothing here has measured that against the playhead on screen.
