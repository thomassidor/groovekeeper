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

Sections to come: the log and replay, undo, conflicts, locks, recovery.
