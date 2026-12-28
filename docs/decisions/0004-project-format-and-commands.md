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
- If the command, or the batch it is part of, does not go through, the copy is removed again.
- Undoing an import takes the asset out of the project and leaves the file in `audio/`, so that redo finds it.

Running a log's commands again (section 7) needs the files that were imported to still be where they were, unchanged. Following the log's patches does not: that is why opening a project follows the patches.

The command layer does not read audio itself. The engine hands it a function that does, and the tests hand it a stand-in.

Sections to come: sound from the project, time stretch, the import report.
