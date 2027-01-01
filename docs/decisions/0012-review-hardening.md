# 12. What the full code review changed

2027-01-01. The owner asked for a code review of the whole app and for its findings to be fixed, and was away while it was done. The choices below touch the command layer and the files a project keeps, which the specification says to ask about first. They were made by me and are the owner's to change.

## The command layer

- **History from the AI.** `history.undo`, `history.redo` and `history.restore` from an agent or an MCP client are held to the same rules as every other change of theirs. They are refused with `CONFLICT` when `meta.baseRevision` is given and is not the current revision. They are refused with `LOCKED` when the step would change a locked track or a track's lock. Undo and redo are refused with `LOCKED` when the step was not made by an agent or an MCP client: the AI takes back its own work, not the user's. The user's own undo is as before.
- **Playback and export are the user's.** `transport.play` and `render.export` from an agent or an MCP client are refused with `UNSUPPORTED`. The AI measures; it does not start sound or write the song to a place on the disk.
- **Instruments are never offered to the AI.** `plugin.list` and `plugin.getProfile` say `aiMayUse: false` and `aiMayLook: false` for an instrument whatever the settings file holds, and an agent's `plugin.insert` or `plugin.setState` on one is refused.
- **A plugin that stopped the engine** cannot be switched on again by the AI inside a `batch.apply` either.
- **`plugin.setProfile`** checks all of what it was given before it keeps any of it.
- **`section.delete`** can be refused with `CONFLICT`, like the other section commands.
- **Limits on what a message may hold.** A message nested deeper than 64 is refused before it is read. A text of more than 65,536 characters in a command is refused as `INVALID`. A place in the song has a highest value (10,000,000 beats, seconds or bars), and so has a clip's start. An `index` beyond the list is `INVALID` for any size of number.
- **A fault of the engine's own** inside a command is answered with `INTERNAL` and the engine goes on, where it used to end.
- **The old `plugins.scan`**, which scanned any folder it was given, only exists with `GK_TEST_DOOR=1`.

## A project's files

- **A change the log holds is a change made.** When the snapshot (`project.json`) cannot be written after a change, the command is still answered as done: the log holds it, and the snapshot is written again with the next change. `project.save` and closing still report the failure.
- **A half-written line in the log** is cut off again before anything else is written. If that cannot be done, further changes are refused with `IO`.
- **A `project.json` that is ahead of what the log can be read to** is not opened: `project.open` is refused with `IO` and nothing in the folder is touched. Making a copy and opening the older state was looked at and not chosen, because it is not clearly safe.
- **Measurements are at version 2.** The third-octave bands used to leave holes between them, so a tone between two band centres was counted in neither. They now lie side by side. Readings kept from before are measured again. A sound shorter than 50 ms is no longer called silent.

## The AI's runs

- **Taking an edit back.** The run undoes only when the newest step in the log is its own edit, and sends the revision the undo is meant for.
- **Stop** ends a measurement that is only a measurement at once. The measurement after an edit that is already in the project is still seen through, so that the edit is kept or taken back and not left unjudged.
- **What the user said to a run that did not finish** is told to the run that follows it, also after the app was closed.
- **`runs/progress.json`** and the run files are written to a `.part` file and then renamed. A `progress.json` that cannot be read is set aside under the name `progress unreadable <time>.json`, and the stages start again; the project is not changed.

## The app around the engine

- **One running copy.** A second start of the app opens nothing and brings the first window to the front. Two copies would each run an engine on the same settings and could open the same project.
- **A batch is held to the rule on places.** The window does not choose places on the disk. A `batch.apply` from the window that carries a command naming one (`asset.import`, `project.open`, `project.create`, `render.export`, `plugin.scan` with folders) is refused before the engine sees it.
- **After a failed or cancelled import** the engine is put back on the project that was open before. Where none was, or it can't be opened again, the app starts a new engine without a project (2027-01-01, later the same day). The engine has no command to close a project, and none was added: a new engine is what leaves nothing of the old project behind (its plugins, their windows, what was being made for it), and the command layer stays as it is. It is asked for, so it is not counted or shown as the engine having stopped. What the import made stays on the disk.
- **A running import can be cancelled.** No further command is sent once Cancel is pressed. What was made up to then stays in its folder.
- **A project that ends the engine twice in a row while it is opened again** is left closed, and the app says why, so that the app is not left without an engine.
- **A Linux computer without a keyring** counts as one that cannot keep an API key. Electron would otherwise keep it with a fixed password, which protects nothing.
- **The window is refused every browser permission**, and cannot be made lower than 720 pixels.

## The importers

A Live Set that holds more than 5,000 tracks, 500,000 clips or 100,000 samples is refused as too large. Names taken from files and folders are cut to the 200 characters the engine takes. A tempo map with more than 2,000 changes is cut there and the report says so.

## Left as it was

- Processing plugins on muted tracks, so that they take a change of a setting: tried and taken back. A muted track then still fed its sends.
- Keeping a plugin's "touched" mark while it is not processed: it would ask a bypassed plugin for its state four times a second without end.
- Bringing a plugin's window to the front before its picture is taken on Linux: nothing of it can be tried on this computer.
- What KeeperKit itself answers to a call that fails its schema is not in the run file: it needs a change in KeeperKit.
