# 17. A project that is not at the tempo of its recordings

**Date:** 2027-01-02 · **Status:** in effect

## What was found

Three real runs on the owner's own Live Sets (2027-01-02). Several of the Sets are saved at 84 bpm, the tempo of a template, while the music in them was played at 120 or at 174 on gear with a clock of its own. Their clips are warped, with markers that say the tempo they were recorded at. The import is faithful: the project comes in at 84, and so every recording plays at 0.7 or at 0.48 of its speed, as the Set itself does in Live when nothing outside drives its tempo. The bars of the project are then not the bars of the music, and a move such as "the last beat before the chorus" or "a sixteenth" lands beside the beat. In one run the model listed it as a problem for the owner; in another it took the stretch off every clip by hand.

The owner was asked whether the AI should put the project at the recordings' tempo itself when the two clearly disagree. Their word: "Yea".

## What was built

- **`set_tempo`, a tool of the Prepare stage.** It takes a reason and no tempo: the app works the tempo out. It is the stage's first step where it applies, before anything is measured.
- **The tempo comes from the clips' warp markers, not from listening.** Each warped clip says so many beats to so many seconds of its file. The tempo in the middle, by length of audio, is the recordings' tempo where **at least 90% of all audio on the song's own tracks is within half a percent of it** and the project is **3% or more off it**. Audio that is not warped counts against it: it would not follow a change of tempo. A single loop at a tempo of its own is what warping is for, and says nothing.
- **The model decides whether to call it.** The line `TEMPO: …` heads what `get_project` says, in every stage, while the two disagree. The Prepare prompt says to set it first, unless the brief asks for the song slowed down or sped up.
- **One command: `project.setTempo`.** A clip's place is in beats and a warped clip follows the tempo, so every clip stays on its bar and plays as it was recorded. Sections, automation and notes are in bars and beats and stay too. It is one step in the log, with the run's name and its reason, and the user takes it back like any other.
- **Not where a track is left as is.** A change of tempo changes how fast a locked track plays, so the tool refuses, and the model reports the tempo as a problem.
- **Not at the import.** The Set says 84, and someone who slowed a song down on purpose has a Set that looks the same. The import stays faithful; the change is a step of the AI's that is seen, has a reason, and can be undone.

## Known limits

- A project whose clips are not warped has no markers to read. Its recordings' tempo could be measured, but every clip would have to be moved to keep its place in time: not built.
- A project with more than one tempo is left as it is.
- The tempo is what the markers say, to a hundredth: 173.98 and not 174. Warped clips follow it exactly either way.

## Also

`songSeconds`, the length the model is told, read a warped clip as if it played at its file's speed. It follows the markers now.
