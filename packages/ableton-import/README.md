# Live Set reader

Reads an Ableton Live Set (`.als`) and reports what it holds: tracks, clips, tempo, and what can't be carried over.

**This is a probe for M2, not the importer.** It creates no project and writes nothing. The Set is read where it is. No sample file is opened. The importer is M3.

A Live Set is gzip-compressed XML. Ableton does not document the format. What the reader knows comes from looking at Sets written by Live 11.3 and Live 12.3, and it is listed in [src/known.ts](src/known.ts).

## Run it

```
npm ci
node packages/ableton-import/src/cli.ts "path/to/a Set.als"
```

Node runs the TypeScript file as it is, by removing the types. That needs Node 22.18 or later. There is no build step.

| Option | What it does |
|---|---|
| `--project <folder>` | The Set's project folder. Default: the folder the file is in |
| `--approve <folder>` | Another folder in which sample files may be checked for existence. May be given more than once |
| `--max-mb <number>` | Stop when the file unpacks to more than this. Default: 200 |
| `--json` | Print the result as JSON, not as a report |

The command ends with 0 when the Set was read, 1 when the file can't be read as a Live Set, and 2 when the command line is wrong.

## Use it from code

```ts
import { formatReport, readLiveSet } from '@groovekeeper/ableton-import';

const summary = await readLiveSet(file, { maxUnpackedBytes: 200 * 1024 * 1024, approvedFolders: [] });
console.log(formatReport(summary));
```

`readLiveSet` returns a plain object ([src/summary.ts](src/summary.ts)). It throws a `LiveSetError` with a `code` when the file can't be read ([src/errors.ts](src/errors.ts)). `formatReport` turns the object into text.

## What the report shows

- The Live version that wrote the Set, with a warning when it is not Live 11 or 12. The reader tries anyway.
- Tempo and whether it changes, time signature, locators.
- Every track in order: kind, name, group, colour index, and its number of Arrangement clips, Session View clips and take lanes.
- Audio clips in total, how many are warped, and how many sample files are there, missing, or outside the project.
- By track, what can't be carried over: MIDI tracks, Ableton's own devices, racks and Max for Live devices by element name, and third-party plugins by name. No plugin is loaded.
- Elements the reader does not know. They are skipped and counted, never fatal.

## Protection against damaged and harmful files

Each of these has a test in [test/](test/).

| Risk | What the reader does |
|---|---|
| A small file that unpacks to something huge | Unpacks as a stream and stops with `too-large` when the unpacked size passes the limit. Default 200 MB. The XML is never held as one string |
| Elements nested without end | Stops with `too-deep` past 256 levels. The real Sets it was tried on reach 37 |
| A DOCTYPE, outside entities, entities that grow | **A file with a DOCTYPE is refused** (`doctype`). Live never writes one, and an entity can only be defined inside one. The parser, saxes, would not act on a DOCTYPE anyway: it knows the five entities XML defines and no others, and never fetches anything |
| Not gzip, cut short, damaged, not XML, not a Live Set | A `LiveSetError` that says which: `not-gzip`, `truncated`, `damaged`, `not-xml`, `not-live-set` |
| A file reference that points out of the project | A sample is only checked for existence, and only inside the project folder or an approved folder. Anything else is reported as "outside the project" and the disk is not asked about it. A link inside the project that leads out of it counts as outside |
| Names that carry control characters | Names are untrusted text. The result keeps them as they are. The report strips control characters and the marks that reorder text, and cuts long names |

## What it does not know yet

- **Only Live 11.3 and 12.3 have been seen.** Other versions of 11 and 12 may write elements that show up as skipped.
- **Not seen in a real Set, written from what is known about the format:** return tracks, locators, tempo changes, time signatures other than 4/4, VST2 and Audio Unit plugins, frozen tracks, missing samples.
- **`RelativePathType`** says where a sample's relative path starts. Only 3, the project folder, is resolved. The other values point at Live's library or a pack, and are reported as outside.
- **The time signature** is one number in the file. The rule that turns it into two figures (`timeSignature` in `src/known.ts`) is checked against 4/4 only.
- **Instruments** are not told apart from effects. Every device on a track is listed.

## Tests

`npm test` at the root. Every Set in the tests is made up: the XML is built by hand in [test/made-up.ts](test/made-up.ts) and gzipped by the test. Nothing in the tests comes from a Set that Live wrote. Sets made in Live 11 and 12 by a person are a requirement for the importer's tests in M3 (SPEC section 16).
