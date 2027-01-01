# 4. The project format and the command layer

Date: started 2026-12-28. Status: **open**, filled in step by step through M3. SPEC sections 4 and 6 say what the project holds and which commands there are. This file records the choices they leave open. Changing what SPEC itself says is the owner's call and is not done here.

## 1. One schema source

`packages/protocol/schema/protocol.json` describes every command, every event, the error codes and the project file, as JSON Schema (draft 7).

- **TypeScript** types are generated from it by `packages/protocol/build.mjs` into `src/generated.ts`, which is checked in. `npm run check` fails when that file is stale. The generator knows a small part of JSON Schema and stops at any keyword it does not know, so a schema can't say more than its type shows.
- **The engine** has the same file built in, byte for byte, and validates with it (the `json-schema-validator` library, 2.4.1, MIT, on the JSON library the engine already uses). A command that does not fit is refused with the code `INVALID`, a message, and a JSON pointer to the place.
- **Examples** in `schema/examples.json`, values that fit and values that don't, are held against the schemas in the engine's tests.

Why not write the types by hand on both sides: SPEC section 3 asks for one source, and two hand-written copies drift.

Why JSON Schema as the source, and not TypeScript or C++: it is the one form both sides and the agent's tools can read. KeeperKit's tools take JSON Schema as they are.

## 2. The shape of a command

A command is a JSON-RPC request. Its method is the command's name, such as `project.setTempo`. Its params always hold `meta`:

- `source`: `user`, `import`, `agent` or `mcp`
- `runId`, when it belongs to an AI run
- `reason`, one line for the activity list
- `baseRevision`, the project revision the sender last saw

An error is a JSON-RPC error whose `data` holds `code` (one of the protocol's error codes), and where they apply `at`, `range`, `options` and `current`.

## 3. Names carry their units

Every number that is a time, a level or a tempo has its unit in its name: `startBeats`, `offsetSeconds`, `gainDb`, `bpm`. SPEC section 4 asks for an explicit unit in commands; the project file follows the same rule.

## 4. Where a clip sits is in beats; what it plays is in seconds

A clip has `startBeats` on the timeline, and `offsetSeconds` and `lengthSeconds` into its file.

- A clip stays on its bar when the tempo changes. Sections are in bars, and an Ableton arrangement is in beats, so this is the unit the material comes in.
- What a clip plays of its file does not depend on the tempo. Its length on the timeline follows from that and from its stretch.

The cost: a place given in seconds is turned into beats through the tempo map when the command arrives, and back when someone asks. Both directions are exact for a map of constant tempos.

Tempo ramps are not in the format. A Set that has one gets steps, and the import report says so.

## 5. IDs

An id is a kind and twelve characters, such as `trk_0k3m9x2p7q1a`. The engine makes them. The kind in front means a track id can't be passed where a clip id belongs without the schema noticing.

## 6. The project on disk

A project is a folder:

| In it | What |
|---|---|
| `project.json` | The whole state. Written to a new file, flushed to the disk, then swapped in for the old one: it is never half written. |
| `commands.jsonl` | The command log: one line of JSON for every change, from the project's first moment. |
| `audio/`, `runs/`, `plugin-state/`, `cache/`, `exports/` | As SPEC section 4 names them. |

`project.json` is written again every 64 changes and when the project closes. In between, the log is ahead of it.

## 7. The command log, and what "confirmed" means

A change goes through these steps, in this order:

1. The params are held against the command's schema.
2. The command runs on a copy of the state. If it refuses, the copy is thrown away.
3. The new state is held against the project's schema. The engine does not trust its own commands: one that would leave a broken project is refused with `INTERNAL`, and nothing is written.
4. The difference between old and new is worked out as a patch, and the patch back as well. Both are tried.
5. The line is written to the log and flushed to the disk.
6. Only then is the new state the state, the event sent, and the command answered.

So a command that was answered is on the disk. One that was not answered may or may not be.

A line holds: `seq`, `revision`, `at`, `command`, `params` (with `meta`), `patch`, `undo`, and `made`: the ids the engine made up while running it.

**What is logged is what happened, not only what was asked.** Replaying the commands gives the same state only if the engine makes up the same ids, so those are in the line. And the patch is there too, so the log can be followed without running any command: a later version of a command may behave differently, and the log of an old project still leads to the same state.

`engine/tests/project_test.cpp` checks both ways for 5 random runs of 300 commands: running the logged commands again in a new engine that is handed the logged ids, and opening a folder that holds only the log. Both give exactly the state the first engine had. That is M3's check "replaying a command log recreates the same state".

The revision counts changes and never goes back: an undo is a change, with a revision of its own. `seq` counts log lines. The two are equal today, and are kept apart because a later log line may not change the project.

## 8. Recovery

Opening a project reads `project.json`, then applies the patches of every log line after the one the file was written at.

- A last line that is cut off, or does not read, is where the log ends. The file is cut back to its last whole line.
- If `project.json` is missing, broken or does not fit the schema, the whole log is followed from the start.
- If neither is whole, the project is refused with `IO` and nothing in the folder is touched.
- A project whose `schemaVersion` is newer than the engine's is refused with `UNSUPPORTED` and not touched.

The answer to `project.open` says how many commands came from the log (`recovered`).

`packages/protocol/test/engine-project.test.ts` kills the real engine five times in the middle of a burst of 200 commands. Every time the project opens to a state that holds every confirmed command, and no command half or twice. On the Windows PC the kill landed with 17 to 36 of the 200 applied.

What this does not cover: a disk that lies about having flushed, and a folder on a network drive or in a sync service that rewrites files behind the engine. SPEC section 12's power-loss case needs a real machine and a human.

Measured on the Windows PC (NVMe disk): 0.5 ms for a command with its flush, 3000 commands in a log of 1.2 MB, and 46 ms to open that project again.

## 9. Undo

Undo applies the stored patch back, and redo the stored patch forward. They are log lines like any other (`undoes`, `redoes` name the line they act on), so what can be undone is known again after the project was closed, and after a crash.

- A new change ends what could be redone.
- A batch (`batch.apply`) is one line, so one undo takes all of it back. This is what an AI run's steps and an import use.
- A checkpoint names a place in the log. Making one is not an edit: undo passes over it, and it stays.
- `history.restore` brings back everything but the list of checkpoints, and is itself one step that can be undone.

Undo is linear in M3: one line of steps for the whole project. Taking back one AI run while keeping later edits (SPEC section 6, "per run") builds on the same lines, by run id, and is M4's.

## 10. Patches compare lists by id

The difference between two states is a JSON Patch (RFC 6902) with `add`, `remove` and `replace`. Lists whose items carry an `id` are compared by id: taking out one clip of 500 is one step, not 498. Items that change places make the list be written anew, which is correct and larger.

The same patch goes to the clients in the event `project.changed`, with two more steps for `revision` and `seq`. A client that holds the state at `fromRevision` applies it and holds the state at `revision`. `ProjectMirror` in `packages/protocol` does that, and fetches the whole state when an event does not fit. In the test, 150 random commands leave the copy equal to the engine's state with no refetch.

## 11. Conflicts

A command may say which revision its sender last saw (`meta.baseRevision`). The engine keeps, in memory, the revision at which each thing last changed: each track, clip, part, section and asset by its id, and each top-level field by its name.

What counts as a change to what:

- A change inside a thing marks the innermost thing with an id: a clip whose gain changed, not its track.
- Putting an item into a list, or taking it out, also marks the list's owner: a track whose clips are no longer the same.

A command that would change something that changed after `baseRevision` is refused with `CONFLICT`, and the answer holds what is there now (`current`). A command on something nobody touched goes through, even from an old revision. Without `baseRevision` nothing is checked: the user's own edits always apply.

So when the user turns a track down while the agent works, the agent can still change a clip on that track, and can't change the track's own settings without looking again.

After the project is opened again, nothing counts as changed. A run does not outlive the engine that started it, so no old `baseRevision` is left to compare with.

The project file has no revision on each item. An earlier draft had one; keeping it in memory gives the same answers and leaves the file, and every patch, smaller.

## 12. Locks

A track marked "leave as is" (`locked`) refuses every command from the agent or MCP that would change it, with `LOCKED`: its settings, its clips, and clips moved onto it or off it. That includes changes a command makes on the side: removing a bus that a locked track plays into would change the locked track, so it is refused too.

Commands from the user and from an import go through. The lock is the user's instruction to the AI, not a write protection against themselves.

`track.setLocked` is refused from the agent and MCP in both directions. SPEC section 9 says lock commands are never offered to the agent; the engine does not rely on that.

## 13. Tracks

- The master is made with the project, is always last, and can't be removed, moved, soloed or routed.
- A track plays into a bus or into the master. A chain of buses that leads back to where it started is refused.
- Sends go from audio tracks and buses to return tracks.
- Removing a track removes its clips. Tracks that played into it play into the master, and sends to it are removed. One undo brings all of it back.

## 14. Clips

- Clips go on audio tracks.
- **Clips on one track may overlap, and then both sound.** A Live Set's crossfade between two neighbouring clips is carried over as two clips that overlap with a fade each. Refusing overlaps would make that impossible.
- A place on the timeline is given as `{ beats }`, `{ seconds }` or `{ bar, beat }`: one unit, named. Beats are quarter notes from the start. Bars and the beats inside them count from 1 and follow the time signature, so in 6/8 a bar is three quarter notes long and has six beats.
- `clip.trim` moves a clip's edges and leaves its audio where it is on the timeline. `clip.move` moves the clip with its audio.
- A clip never plays beyond its file. A command that would make it do so is refused, and the answer holds the range that is possible, in beats, seconds and bars.
- `clip.split` gives two clips that together play what the one did. The first keeps the id.
- Fades that no longer fit after a trim or a split are shortened: the fade in first, then what is left for the fade out.
- The shortest clip is one millisecond.

## 15. Ids from outside

`asset.import`, `track.create`, `clip.add` and `clip.split` take an optional id from the sender. It has to have the right shape and be free. This is what lets an import send one batch that makes a track and puts clips on it: inside a batch, a later command can't otherwise know an id that an earlier one made.

## 16. Imported files

`asset.import` copies the file into `audio/`, marks the copy read-only, and records its sample rate, channel count, length and size. The copy is never written to again.

- The name is kept, without characters that some system can't have in a file name. If that name is taken, also in other letter case, a number is added.
- Mono and stereo files are taken. Others are refused with `UNSUPPORTED`.
- The kinds of file are a fixed list, by the ending of the name, the same on every system: WAV, AIFF, FLAC, Ogg Vorbis and MP3. The systems' own decoders would read more (M4A on macOS, WMA on Windows), and a project holding such a file would be silent on another system. A file with one of those endings that can't be read is refused with `UNSUPPORTED` too, and the refusal's `options` hold the endings.
- **MP3 is read by the system's decoder**, not by code in the engine: Windows and macOS have one, Linux does not, and there an MP3 is refused with the reason ("convert it to WAV or FLAC first"). JUCE carries an MP3 decoder of its own, which is off (THIRD_PARTY.md); turning it on would make MP3 work the same everywhere and is the owner's choice. An MP3 is not exact to the sample either: a made-up file of 5.224 seconds was read as 5.212. Good enough to listen to, and a reason to ask for WAV when something has to line up.
- WAV and AIFF are played as they are. **FLAC, Ogg Vorbis and MP3 are decoded once** into `cache/decoded/<asset id>.wav`, and that copy is played. Tracktion reads compressed files through a buffer that a thread of its own fills, and a render that gets ahead of that thread is handed silence or noise: 8 of 25 renders of one Ogg file came out wrong before this, 25 of 25 alike after. The cache can be deleted: a copy that is missing or not whole is made again the next time the project is shown. The copy is made on the engine's thread when the project is built; a long file holds the engine for that time once. To be moved off that thread when it is felt.
- If the command, or the batch it is part of, does not go through, the copy is removed again.
- Undoing an import takes the asset out of the project and leaves the file in `audio/`, so that redo finds it.

Running a log's commands again (section 7) needs the files that were imported to still be where they were, unchanged. Following the log's patches does not: that is why opening a project follows the patches.

The command layer does not read audio itself. The engine hands it a function that does, and the tests hand it a stand-in.

## 17. Sound from the project

The engine builds Tracktion's edit from the project, in one place (`Host::Impl::build` in `engine/src/host.cpp`). Nothing of Tracktion's own file format is kept.

- **Clips are placed in seconds**, worked out from the project's tempo map by the command layer's own timeline. Tracktion's tempo sequence is set too, for what will follow the tempo later (plugins, the metronome), but no clip's place depends on how Tracktion counts beats. Measured: a clip lands on the sample its place says; a place between two samples goes to the nearest one.
- **Pan is linear, and named so in the build**: the left side gets `1 - pan` times the level and the right `1 + pan`. In the middle both are at the track's level; all the way to one side, that side is 6 dB up and the other silent. This is Tracktion's default today; it is set by name so that a change of the default changes nothing here. Live's law is another one (constant power). An import does not need the same law: a pan and a volume from Live can be turned into the pan and volume that give the same two levels here. That is for step 9, and the import report will say so.
- **Fades are straight lines** from and to silence. Measured against a straight line: within 0.0000001.
- **Solo is worked out in the build and reaches Tracktion as mute.** While any track is soloed, a track with clips sounds only if it is soloed itself or plays, directly or through other buses, into a bus that is. Buses and return tracks stay open and carry what still reaches them. Tracktion's own solo silences the bus a soloed track plays into, which leaves nothing to hear. Open: soloing a return track alone gives silence, because the tracks that send to it are silenced. To be looked at again with the mixer.
- **A send is taken after the track's own volume and pan** and arrives on the return track through a bus of Tracktion's (aux send and aux return).
- **A file at another sample rate than the project's** is converted while it plays, by Tracktion. Measured with clicks at 44.1 kHz in a 48 kHz project: each within one sample of its place.
- **A clip whose audio file is missing, unreadable or changed is silent, and the rest sounds.** The file is named once in `warnings`, on the transport and on a render job, however many clips play it.
- **What is heard is built anew after a change**, once the commands that are waiting have run: a burst of commands costs one build. Playback goes on from where it was. This is the simple way and it is enough for M3. It will be heard as a short gap when a change arrives while something plays; changing only what changed belongs with the editor (M4).

## 18. Transport, render and jobs

These commands are part of the protocol and change nothing in the project: no log line, no revision.

- `transport.play`, `stop`, `seek`, `get`, and the event `transport.changed` when playback starts, stops or jumps. While it plays, the meter frames carry the place. Playback stops by itself at the end of the last clip. `transport.setLoop` from SPEC section 6 is left for the editor.
- `render.export` starts a job and answers at once with the job. `job.status` and `job.cancel` take its id; the event `job.progress` is sent as it moves on and once when it ends. The engine remembers the last 20 jobs.
- **A render works on its own build of the project, made when it starts.** The job carries that revision. Commands are answered while it runs, the project can change, and something else can play: none of it reaches the render.
- **The file is written beside its destination and moved there when it is whole.** A cancelled or failed render leaves nothing, and a file that was at the destination is replaced only by a finished one.
- One render at a time. A second is refused with the new error code `BUSY`, which names the running job.
- A render is WAV, stereo, at the project's sample rate or one of 44.1, 48, 88.2 and 96 kHz, in 16 or 24 bits or 32-bit floating point. 24 bits if nothing is said. No dither yet on 16 bits: to be decided with the export dialog.
- Without a path the file goes to the project's `exports` folder as `mix 001.wav`, counting up. With a path it has to be a full path ending in `.wav` whose folder exists.
- The render runs in slices of about 20 ms on the engine's own thread, between commands, not on a thread of its own. SPEC section 3 asks that rendering stays off the audio thread, and it does. Measured on the development PC: ten minutes of one track to 24 bits in 2.6 seconds, 230 times as fast as playing it (SPEC section 11 asks for 5 times); a command sent while a render ran was answered in 32 ms, three runs alike: one slice of the render and the command itself. A thread of its own is the next step if slices turn out to hold up playback or commands on a large project.
- **Each slice is asked for from a helper thread, not posted by the slice before it.** Found in CI on Linux: when a slice posts the next one itself, the message loop never finds its queue empty, and JUCE's loop on Linux then stays inside one call until the whole render is done. A test that ran the loop for 30 ms came back with ten minutes rendered. On Windows, posted messages come before painting and input, so a plugin's window would have stood still during a render. Asked for from outside, the next slice arrives a moment after the last one returned, and what else is waiting gets its turn.

## 19. Parts, variants and plain file import

SPEC section 4 groups what is imported into parts (one musical role), variants (alternative recordings of a part) and variant sets (variants of several parts that were one performance, such as the microphones of a drum take). Section 5 lists the commands for them under the arrangement, which is M5. They are brought forward to M3, because an import that throws the grouping away would have to be done again later.

**Commands:** `part.create`, `part.update`, `part.delete`, `part.assignVariant`, `part.removeVariant`, `part.linkVariantSet`.

- A variant is a stretch of an asset. If nothing is said it is the whole file, and its name is the asset's.
- A set holds at most one variant of each part, and at least two variants. A set that is left with one is cleared.
- Deleting a part leaves its tracks, without a part. Tracks that are locked stop an agent from doing it.
- The same asset can be a variant of two parts. Nothing forbids it, and a room microphone may well be both.
- What these commands do not do yet: choose which variant plays in which section (`arrangement.chooseVariant`, M5). Until then a part's track holds a clip of its first variant.

**Plain file import** is not a command of its own. It is a proposal made from the files' names, shown to the user as a table, and then ordinary commands with the source `import`. `packages/file-import` holds both halves.

The proposal reads names only, never the files:

1. Files that are not one of the kinds above are listed with the reason. Files nobody put there (`.DS_Store`, `._x`, `.asd`, `Thumbs.db`) are passed over.
2. Folders that every file shares say nothing and are left out, and so are folders that only hold files: `stems`, `audio`, `bounces`, `exports` and the like.
3. Folder first: if a folder names a role, the folder is the part and the file is the variant. `drums/verse-tight.wav` is the part "drums", variant "verse-tight".
4. Then the name: the words up to the last one that names a role are the part, the rest is the variant. `bass_02.wav` is the part "bass", variant "02". A number in front is the order of an export and is dropped.
5. When a name holds words of two roles, a fixed order decides: "bass guitar" is a bass, "lead vox" a vocal, "bass drum" a kick.
6. The microphones of a drum kit (kick, snare, hi-hat, toms, overheads, room) are parts of their own. Those that share a folder and a take are proposed as one set.
7. When neither folder nor name says what it is, the role is `unknown` and a question is put to the user, as the SPEC asks. Nothing is guessed from the sound.

The plan then makes, for every part: the part, an asset and a variant for each file, a track that belongs to the part, and a clip of the first variant at the start. Sets are linked last. The ids are made up by the sender (section 15), so that later commands in the same batch can refer to earlier ones. Up to 500 commands go in one batch. A batch goes through whole or not at all: one unreadable file stops the batch it is in, and the files already copied for that batch are taken away again.

To decide with the interface (M6): whether the user corrects the table before anything is made (the functions are split so that this is possible: propose, change, plan), and whether an import into a project that already holds tracks is offered.

## 20. Time stretch

**The library is Rubber Band 4.0.0**, as the M3 plan proposed: GPL-2.0-or-later, built into the engine from its single source file, the same code on all three systems. It built on the first try. SoundTouch, the fallback, was not needed.

**The engine calls it itself, ahead of playing.** Tracktion Engine can stretch while it plays, and that is left off. A stretched clip's audio is made once, from the clip's own piece of its file, and kept as `cache/stretched/<sum>.wav`. The Tracktion edit then holds an ordinary clip that plays that file.

- Playing and rendering read the same samples, and the same stretch gives the same file every time.
- The library runs "offline": it sees the whole piece before it gives anything back, which sounds better than stretching while playing, and it keeps to the length it is given. A clip is as long as its stretch says, to the sample.
- The file's name is a sum over everything the result depends on: the library and how it is called, the file, the piece of it, the lengths, the pitch and the fixed places. A clip that is cut, copied or undone finds its file again. The cache can be deleted.
- Files that nothing plays any more are removed after a day.
- **The price:** the stretch is worked out when the project is built for playing. Measured on the development PC: one minute of stereo at 48 kHz in 5 to 6 seconds with the finer method, ten times as fast as playing it. A change of tempo makes every clip with markers be stretched again. The engine does not answer while it stretches. Moving that work to a job with its progress shown is **to do before the arrangement work of M5**, which stretches many clips.
- **What is done about it so far:**
  - *A stretch that moves nothing is no stretch.* Markers that sit at the song's own tempo, as Live writes them for a recording made to its click, leave every sample where it is. Such a clip plays its file as it is, until the tempo changes under it. The test is half a sample at 384 kHz, at every place where the clip's speed could change.
  - *The missing files of a project are made together*, on up to eight threads (half the PC's, at most), the longest first.
  - *The audio goes through in pieces.* A recording is never held whole in memory, neither as it goes in nor as it comes out.
  - Measured with made-up audio shaped like the owner's longest: two clips of 14 minutes at 96 kHz, a marker every second, each 1.3% off the song's tempo, take 47 seconds together (before: about three minutes each, one after the other, with 1.3 GB held). Eight clips of two minutes take 7 seconds. The same clips at the song's tempo: no stretch at all.
  - A stretched file is kept as 32-bit samples: 14 minutes of stereo at 96 kHz is 650 MB in the project's cache folder. The cache can be deleted.

**What a stretch is** (`Stretch` in the protocol), one of two, with a pitch shift beside either:

| | Says | Follows the tempo |
|---|---|---|
| `timeRatio` | How long the audio plays, compared to as recorded. 0.25 to 4. | No: the same number of seconds at any tempo |
| `markers` | Pairs of a second of the file and a beat. Between two markers the audio runs evenly. | Yes: the clip is as many beats long at any tempo |
| `pitchSemitones` | Up or down, without changing the length. -24 to 24. | |

- A clip still says what it plays of its file in seconds of the file (`offsetSeconds`, `lengthSeconds`). How long it plays for follows from that and the stretch. Fades are in seconds as played.
- **Markers belong to the audio, not to where the clip sits.** Their beats are the audio's own count, as in Live. The clip's start is the second of the file it begins at, so moving, trimming and cutting a clip leave its markers alone, and both halves of a cut clip keep the same list.
- One place in the code (`ClipTime`) turns seconds of the file into seconds on the timeline and back. The commands (trim, split, fades) and the engine that plays the clip both use it.
- A stretch that asks for less than a quarter or more than four times the length, anywhere along the clip, is refused. A later change of tempo is not checked against this.
- `clip.setStretch` with `null`, or with a stretch that changes nothing, takes the stretch away, and the clip plays its file exactly again.

**Two of the library's engines are used.** Its finer one ("R3") for one even rate. With markers it changed speed when it had read past a marker, not when it played it: bursts landed more than 100 ms from their place. Its faster one ("R2") plans the whole stretch from the fixed places first and keeps them, so that one is used when there are markers or a change of tempo inside a clip.

Measured by `engine/tests/project_sound_test.cpp`:

| What | Result |
|---|---|
| A 440 Hz tone at 1.25 and 0.8 times its length | 440.0 Hz, level within 3 percent, length exact to the sample |
| The same an octave up | 880 Hz within 1, length unchanged |
| Bursts through three markers at three speeds | each within 7.7 ms of its beat |
| Bursts through a change of tempo inside the clip | within 4.4 ms |
| A clip with markers, trimmed and cut in two | within 6.9 ms |

That is M3's "a stretched tone keeps its pitch and lands on its markers". How it sounds is not something a test says: listening to a stretched clip is a check by hand, and which engine to use for what material may change after it.

Not yet: stretching the variants of a set together (the commands for choosing variants are M5), and a choice of character for the stretch (drums, voice, whole mix).

## 21. Sections and the import report

Two things an import leaves behind had no command yet. Both are in the log like everything else.

- **`section.create`, `section.delete`.** A section is a named run of bars. Sections do not overlap and are kept in the order of their bars. Which variant plays in which section is the arrangement's (M5): a new section has no choices.
- **`project.setImportReport`.** The report is three lists, each item a kind, a name and a note: what was carried over, what was changed on the way, what was left out. `null` takes it away. Each list holds up to 5000 items.

A warp marker may now lie beyond the end of its file, as Live writes them, and a clip may hold 20000 of them.

## 22. Import from a Live Set

`packages/ableton-import` reads the Set (decision 0003, part 4) and turns what it read into commands with the source `import`. The Set and its samples are never changed. The engine copies the files it is given into the new project.

**The steps**, in `runLiveSetImport`:

1. `project.create`, with the source `ableton`.
2. Every sample that was found, and every exported file that is used, through `asset.import`. Only after this is it known how long each file really is, and which ones the engine can't read.
3. The plan is made again with those lengths, and sent: tempo, tracks, sends, clips, variants, sections, the master's volume.
4. The report, through `project.setImportReport`.

**One thing that can't be taken does not stop the import.** The commands for one thing (a track with its mix, a clip with its stretch and fades) are a step. Steps go in batches of up to 500 commands. When the engine refuses a batch, its steps are sent again one by one: the one at fault is left out and listed with the engine's reason, the rest goes through.

**What becomes what**

| In the Set | Here |
|---|---|
| Tempo | The tempo map. Where the tempo glides between two points, it changes in steps a beat apart, each at the tempo of its middle. Measured on a made-up glide of 40 BPM over 4 beats: the end is reached 1.2 ms from where the glide reaches it |
| Time signature | The one the Set starts with. Changes along the song are listed as left out |
| Locators | Sections. Each runs to the next locator, the last to the end of the last clip. A locator inside a bar is moved to the nearest bar line and that is said |
| Audio track | An audio track, and a part with the track's name. The role is guessed from the name as in plain file import |
| Group | A bus. The tracks in it play into it. A group with nothing in it that is carried over is left out |
| Return track | A return track. **Muted when it had devices**: without them it would only make what is sent to it louder |
| Volume, pan | The volume and pan that give the same level on each side. Live's law is sine curves with 0 dB in the middle and 3 dB up at a side (its manual); here it is linear (section 17). So a track panned in Live is up to 3 dB lower here, and sounds the same |
| Track switched off | Mute |
| Sends | Sends, from audio tracks and groups. A send at Live's lowest setting is no send. A send from one return to another is listed as left out |
| Main track volume | The master's volume |
| Arrangement clip, not warped | A clip that plays the same seconds of the file. Transposed, Live plays it faster or slower as a tape would: here it is stretched and shifted by as much (`timeRatio` and `pitchSemitones`) |
| Arrangement clip, warped | A clip with the Set's warp markers as its stretch, and its transposition as a pitch shift. What it plays of the file is worked out through the markers |
| Looped clip | One clip for each time round, up to 150 |
| Clip gain | The clip's gain |
| Fades | Fades in seconds, straight. Live's default fades of a few milliseconds are not carried over |
| Clip of Session View, clip in a take lane | A variant of its track's part: a stretch of a file. Its warp markers are not kept: a variant has none |
| Clip that is switched off | Left out and listed |
| MIDI track | Left out and listed, with what to do: Freeze and Flatten, or export it and use "Set plus stems" |
| Audio track with no audio | Left out and listed |
| Plugins | Listed by name and format, one by one. Not loaded |
| Live's own devices, racks, Max for Live | Listed in one line for each track |
| Automation | Listed for each track, with whether its volume or pan is among it. Not carried over: automation is not in the project yet |
| Missing file, file outside the project folder, file the engine can't read | Its clips are left out. The file is listed by name with how many clips that is and on which tracks. Nothing is put in its place |
| Track colours | Carried over since 2027-01-01: Live stores a number from 0 to 69 into its palette of 70 colours, and `live-colours.ts` holds what each stands for, measured from a picture of the palette. The window shows the nearest of its twelve. A number outside the palette is reported, and the track is shown in the colour of what it is |

A clip that begins before its file does, or runs on past its end, is cut to what the file has. That is said when it is more than a tenth of a second.

**Set plus stems.** The user also gives a folder of tracks exported from Live. A file belongs to the track it is named after: its name is the track's, or ends with a space and the track's, since Live puts the Set's name in front. The longest name wins.

- A track with a file becomes an audio track that plays the file from the start, at 0 dB and in the middle. This is how a MIDI track comes along.
- Its sends are kept. A send is taken after the track's volume in Live and here, so the file sends what its track sent.
- A return track with a file becomes an audio track too, and nothing sends to it: what it gave back is in the file.
- A group's file is not used when the tracks in the group are carried over themselves.
- Tracks without a file are carried over from their clips as above. Files that fit no track are listed.

**What is assumed and not yet seen.** Ableton does not document the format. The four real Sets the reader was tried on have warped and plain clips, a few loops and take lanes. They have no fades that are not Live's default, no sends in use, no frozen tracks, no tempo changes, and no group that holds audio. So:

- **Fade lengths are read as beats.** The planner says so in the report whenever a clip has a fade.
- **Exported files are taken to start at the start of the song** and to hold each track's volume and pan. That is how Live exports "All Individual Tracks" from the start; an export of a selection would be placed wrong.
- **Frozen tracks.** SPEC section 5 asks whether the audio Live rendered for a frozen track can be used. The reader now keeps a frozen track's rendered clips and their files apart (`frozenClips`, `frozenSamples`), but the import does not use them: none of the real Sets has a frozen track, so there is nothing to check the idea against. A frozen audio track plays its own clips without its devices, and the report says so. To settle it, a Set with a frozen track made in Live is needed.
- The made-up Sets in the tests say what the importer does with what the reader gives it. They can't say that Live means by its numbers what is assumed here. That needs Sets made in Live by a person (SPEC section 16), and the check against Live's own export (section 23).

**For the owner to confirm:** muting a return track whose devices are left out; a part for every audio track; that clips of Session View and take lanes lose their warp markers when they become variants; that an audio track with no audio on it is left out.

**Trying it without making anything:** `node packages/ableton-import/src/cli.ts <file.als> --plan [--stems <folder>]` prints the report an import would write. No engine runs and no file is copied.

## 23. The check against Live's own export

M3's check: an imported Set with only audio tracks and no devices lines up with Live's own export within 10 ms at every clip start. There is no interface yet, so the check is two commands (`packages/ableton-import/src/check-cli.ts`):

```
node packages/ableton-import/src/check-cli.ts import <file.als> --into <new folder> --render <ours.wav>
node packages/ableton-import/src/check-cli.ts compare <file.als> --ours <ours.wav> --live <export from Live.wav>
```

- **import** makes a project from the Set with the real engine and renders it. The engine counts time itself: no sound is played. The Set's audio is copied into the new folder; the Set and its samples are not changed.
- **compare** reads the Set again, works out where every clip of the Arrangement begins, and looks at both files around each of those places. It prints one line for each clip start, and ends with 0 only when every one that could be compared is within the limit.

**What is compared is loudness over time, not samples.** The two files are never alike sample for sample: Live stretches by another method, and in a mix other tracks play at a clip's start. For every thousandth of a second the loudness is worked out, and the 350 ms around a clip start in Live's file are looked for in ours, up to 100 ms either way. The files may differ in sample rate and format (WAV or AIFF, PCM or float).

A place says nothing when there is silence in Live's file, or a sound that does not change, such as a held note. Those are counted apart and are not a pass. A place where nothing nearby sounds alike counts against the result.

**On a made-up Set** (`test/check.test.ts`): a clip that is not warped, one with three warp markers, one looped three times and one transposed an octave down, across a change of tempo. The file to hold the render against has a burst wherever the Set's numbers, worked out by hand, put one.

| Clip start | Apart |
|---|---|
| Not warped | 0 ms |
| Warped, through markers | 5.9 ms |
| Looped, three rounds | 0 ms each |
| Not warped, an octave down | 5.0 ms (the burst is twice as long there, so its middle is 5 ms later) |

A file that is 30 ms off is reported as 30 ms off at every start.

**What this does not show** is that Live reads its numbers as assumed here. For that the owner has to run the two commands on a Set of their own with only audio tracks and no devices, and Live's export of it from the start of the song. **That is the open by-hand check of M3.**

**Long warped clips take a while.** Two of the owner's Sets hold clips of 14 minutes at 96 kHz, each warped with about 900 markers. In one Set those markers sit within a few thousandths of a percent of the song's tempo, in the other 1.3% off it: both are real stretches. All of a project's clips are stretched together (section 20), which for eight such clips should come to about a minute on the development PC, and the engine does not answer meanwhile. The render in the import command waits for it.

## 24. Where M3 has run

| System | How | Result on 2026-12-29 |
|---|---|---|
| Windows 11 | By hand and by the tests, on the development PC | Passes |
| Windows Server 2022 | CI | Passes |
| Ubuntu 24.04 | CI | Passes |
| macOS 15 on Apple Silicon, the pinned image | CI | Passes. For most of the night its job was cancelled before it started, for lack of machines (decision record 3); it ran in the morning |
| macOS 15 on Intel | CI, once, from a branch made for it and not merged | Passes: the engine's tests and all 210 tests with the real engine |

What the first runs away from the development PC found:

- **Linux:** a render never let go of the message loop (section 18).
- **Windows Server 2022:** a file that the engine has mapped into memory can't be deleted there, where Windows 11 lets it go. Only a test relied on it. For the product it means that an audio file of an open project can't vanish under the engine on every Windows, which is no loss.
- **macOS:** Rubber Band, built with its own FFT so that all three systems run the same code, reached for a function that only GNU's library has (`sincosf`); its switch for systems without it is now set on Apple. And one test did not compile.
- Nobody has heard or seen any of it on a Mac or on Linux.
