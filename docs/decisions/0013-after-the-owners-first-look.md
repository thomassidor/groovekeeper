# 13. What changed after the owner's first look at the app

2027-01-01. The owner opened the sample projects in the app and sent thirteen pictures of it, each with what they wanted different, and then said to go ahead and to use my judgement. Everything below is what they asked for. How each was done is my choice, and theirs to change. Three of them touch what the specification says to ask about first: they add controls the user works by hand, they change what a command answers, and they add to what the engine sends.

## Controls for the user's own hands

The app is one where the AI does the work and the user watches, says and undoes. These were asked for by the owner, one by one:

- **A track's name** is changed where it stands in the list: a double-click or F2, Enter to keep, Escape to leave. It is `track.update`, as the AI's own renaming is, and is undone the same way. The master keeps its name.
- **How tall the rows are** is chosen at the foot of the timeline, beside the zoom: lower, taller, and "Fit", which makes all tracks fill the panel. It is kept for the next time the app runs. It is a view, not a change to the project.
- **A note for the AI at a place in the song.** A right-click in the timeline, the key C, or the "Note" button opens a small box at that place. What is written there is put in the field where the AI is written to, with the place in front ("At bar 47 (1:30, Peak 1), on "Bass": ..."), and is sent from there like anything else said to the AI. Nothing is kept in the project: a note is words to the AI, not a marker.
- **Which model the AI runs on, and how hard it thinks**, are chosen in Settings, and kept in the app's own `agent.json` beside which of the two ways Claude is used. Opus and "high" until the user says otherwise.

## What a command answers

- **`asset.getPeaks`** gives its levels on a scale of decibels (72 dB over the 255 steps of a byte), where they were on a straight scale. On the straight scale a recording 40 dB under full scale had three steps to its whole shape and was drawn as a line. The kept outline files are made anew (their first four bytes say which scale they are on). The version of the protocol is unchanged: the window is the only reader, and it was changed with it.

## What the engine sends while a song plays

- **A second frame beside the meter**, `GKL1`: for each track of the project, in the project's order, its highest level since the last frame and the level in each band of a third of an octave. It is heard by a plugin of ours that stands last on each track of the song that is shown and leaves the sound as it is (none stands on a song that is rendered, so an export is what it was). A track that is muted reads silence. No command asks for it and none switches it off: whoever does not know the frame never sees it, since a frame that is not a meter was always passed over.

## What the window shows

- **One row less at the top.** The menu (File, Edit and so on) was hidden until Alt is pressed; its keys work as before. The system's own title bar stayed at first: at the smallest window the top bar has little to spare and the window's buttons need 138 pixels. The owner then asked for one bar, and decision 14 says how it was built.
- **The name of the app in the top bar** went to the page where a project is opened. Since decision 14 it opens the menu, whose first line is that page.
- **Settings is one part at a time**, chosen by its tabs, where it was one long page that the tabs scrolled.
- **A track's volume over the song** is drawn on the track that is picked and on those the AI is changing, and no longer on every row.
- **A quiet recording's waveform is drawn taller than it is loud**, so that its loudest place nearly fills the row (40 dB at most). The shape is what the timeline is looked at for; the levels are read in the panel below.
- **The AI's words at the end of a stage** are asked for as at most five short bullets (`prompts/v2`, and shorter limits on what the tools take), and are shown as a list. Words that came as one long paragraph, from runs before this, are taken apart at their sentences.
- **A project's whole name** is said when its line in the list of recent projects is pointed at, where a long one is cut. The owner asked for the file's name there; the folder it is in is not said, since the page is told no place on the disk (`0005`, "What was open before"), and the name is what the line is cut from.
- **A bus stands above the tracks that play into it, which are indented under it; the returns stand at the foot, by the master** (the owner, 2027-01-02: "Tracks under a bus could probably benefit from being indented?", "shouldn't send effects be in the bottom with master?"). A bus the AI made stood last, far from its tracks, and a return wherever it was made. It is how the window shows them (`apps/desktop/src/window/track-order.ts`), at the one place the project comes into the window: the project keeps its own order, nothing sent to the engine goes by a place in a list, and the levels of playback, which the engine counts by its own order, are put in the shown order with the tracks. A tree of buses stands where the first of its tracks stood. The track header of the design has a depth for it (`--in`), and the made-up song of the drawings has its buses above their tracks.
- **A note that is written before the AI was started** has no field to go to. The box says so, and the note is kept and stands in the field once there is one.
