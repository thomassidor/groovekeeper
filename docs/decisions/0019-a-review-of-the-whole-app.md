# 19. What a review of the whole app found

**Date:** 2027-01-02 · **Status:** in effect

The owner asked for a code review of each part of the app, and for what it found to be fixed. Six readers took one part each: the engine's core, its sound processing, the desktop app's main process, the AI package, the window, and the protocol with the importers. Each finding was checked against the code before it was changed. What follows is what was found and what was done, by part. Most of it is a fault put right; where a fix is a choice, it says so.

## The engine's core

- **A project file that names a file outside its own folder** (`audio/../../x.wav`) is refused when it is opened. A made-up project could have had the engine read, and for a sound of its own write, outside the folder.
- **A project that can't be opened or made leaves the open one open.** The open project used to be closed first.
- **A log that names a step to take back that is not there** is read as a plain step; it used to be used as a place in a list unchecked.
- **Warp markers far beyond any song** are refused (a bound in the schema, and a rate that is no number is caught).
- **A made sound is written beside its name and renamed**, as every other file is, and a sound that can't be made again is named in the answer (`notMade`) in place of being passed over.
- **A fault while measuring ends the job as failed.** It could leave the job "running" for good, or, thrown in a measuring thread, end the engine.
- **A reading kept from an earlier measurement is used only if it is whole.**
- **A sound the engine makes again is not refused as a changed recording**, and **an outline that could not be made is tried again once its file has changed.**
- **A failed import leaves no half file behind.**
- **A command that builds on a revision from before the project was opened is refused**: what changed before then is not known, so nothing can be said to be unchanged. (A choice: the AI reads the project again. It starts every run by reading it.)

## The engine's sound

- The hum search no longer copies the whole sound three times over (gigabytes for an hour of audio).
- A sample that is no number, in a damaged file, counts as silence: one of them used to stay in the loudness filters for the rest of the file.
- The glitch and the filter sweep of the day's other change: a switched-off effect adds no delay, an effect switched on starts clean, the glitch is off while the song stands still and begins again after a jump.
- **Left as it is:** a track muted in the middle of a glitch keeps the glitch's state until playback stops. It is not heard, and the next start clears it.

## The desktop app's main process

- **The page can't have a file measured.** `sample.measure` names a place on the disk, and was missing from the list of commands the page may not send.
- **Quitting does not wait for ever** on an engine that hangs: the AI's work gets eight seconds, a plugin being listened to five, then the engine is stopped.
- **The API key goes to Anthropic's own address**, whatever an `ANTHROPIC_BASE_URL` in the environment says.
- **Opening or importing another project first ends the AI's work on the open one.** The tail of an edit could reach the other project.
- The app's own files (`agent.json`, `sounds.json`, the key) are written whole, and a new key that can't be kept leaves the old one.
- The walk through the sample folder gives way to the rest of the app, stops when asked, and ends after 20,000 folders.

## The AI package

- **Moments in the same clip come out newest first.** A moment that a later one cut into can't be dropped or put in again before the later one is dropped; the app and the tool both say which one. (A choice: the other way would have been to take both out and put one back, which can fail half-way.)
- **Taking a lift out takes it off the gain the clip has by then**, so what Mix did since stays. A fade comes back only if it is still as the move set it.
- **A dropped moment can be put in again** where it had made a Flair track: the track is found, not made twice.
- **Going back to before Mix or Master keeps the moments as the list shows them.** The checkpoint had them as they were when Arrange ended.
- A moment kept while Arrange runs stays kept; a moment is recorded as soon as it is in the song, before it is measured; it is built on the project as it is after sounds were brought in, and refused if the project changed meanwhile.
- A cut's undo names the clip's own edges, unrounded, and a reversed clip that a cut took out whole comes back reversed.
- **A run gives an engine command up** after a quarter of an hour, and fifteen seconds after Stop: a hung engine no longer holds a run for ever.
- **An AI from outside** is offered the moment tools, and beginning a stage again neither resets its limits nor adds a checkpoint.

## The window

- Notes on a plugin typed just before its page is left are kept. Words being written to the AI, and a note put there from the timeline, survive another page being open.
- A double press on Drop, Bring back or an answer is one press.
- **"Go back to before"**: the question no longer comes up again by itself after a run, Escape closes it from anywhere, Tab stays inside it, and the focus goes back to where it was.
- The playhead no longer starts from where the last playback ended.
- An automated range of a value with no unit reads right ("2 : 1 to 4 : 1"). A number that rounds to nothing has no sign.
- After a rename by Enter or Escape, and after a note box is closed, the keys stay where they were. A rename can't be sent twice.
- Space opens the app's menu when that button has the focus, and does not also start playback. The timeline's frame loop rests under the brief page.

## The protocol and the importers

- **A reversed clip with uneven warp markers, or across a change of tempo**, is drawn and cut where the engine plays it. The sums turned the file round; the engine turns time round.
- A request the engine could not read ends with the engine's words, in place of waiting for good.
- An import report is cut to what the engine's message limit takes, and says how many lines it left off; a name cut in the middle of a sign is no longer sent.
- A Live Set made to hold millions of devices, locators, take lanes or sends is not read to its end; a switch's automation counts as automation.

## Afterwards (2027-01-02)

- **Two sounds of the sample folder with one name and one size** (a hit in each of two packs) were taken for one once the first was in the project. The second now comes in under its name with where it lies.
- The Sounds tab showed a forgotten folder's list for a moment. Seen as a test that failed now and then in CI.

## Not done

- **The key is still kept with the calls Electron now calls old** (`safeStorage.encryptString` and its two companions; a notice at start says so). The new ones answer later, which changes how a key is kept and read back, and that can only be tried with a real key: the owner's to try.

- Nothing was found that needed a change to the project format, the command layer's shape, or the licence.
- The review read code. It did not listen, and it did not run the app on a Mac.
