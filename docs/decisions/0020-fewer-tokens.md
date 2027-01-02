# 20. Fewer tokens for a song, each way behind a switch

**Date:** 2027-01-02 · **Status:** built, off in the app until a song has been compared with and without

The owner: "Let's look into how we can save tokens but not loose quality (maybe even improve it)", and of four ideas from the ideas session: "Let's try it all and then compare before and after".

## Where the tokens go

From the files two real runs of one song left (the same code, the same settings, both on the owner's Claude Code):

| Stage | Turns | Tokens | Of which read again |
|---|---|---|---|
| Prepare | 10 | 0.24 to 0.34 million | 82 to 86 % |
| Arrange | 35 to 40 | 3.5 to 3.7 million | 94 % |
| Mix | 28 to 33 | 1.4 to 2.3 million | 90 to 93 % |
| Master | 6 to 8 | 0.11 to 0.17 million | 73 to 85 % |

- A stage is one talk. Every answer of the model reads everything before it again, and what is read again is nearly all of the count: the talk grows with each tool result and each answer, and is paid for at every turn after.
- In Arrange of one run 57 of 120 calls were measurements, most of them the model finding out where each track has sound. In every stage the first call fetched the project, which the first message already holds.
- **Two runs of the same code differ by 18 % in tokens** (5.4 and 6.4 million). One run before and one after can show a saving of a third, not one of a tenth.

## The four ways, and their switches

`Saving` in `packages/agent/src/stages.ts`: `steps`, `routine`, `short`, `light`. A run's file says which were on (`saving`), the prompts' version (`v4`), how hard the model thought (`effort`) and which short run it was (`step`).

- **`steps`: a long stage is done in short runs.** Each starts fresh: the project as it stands, a new measurement, every edit so far with its reason, and a hand-over of a few lines that the run before wrote with `next_step`. Only the last run has `finish_stage`, whose checks cover the whole stage.
  - Mix in three: balance (levels, pans, what covers the lead), dynamics and space, movement (automation, mono).
  - Arrange in two, where there is flair: the song, then the moments. The ideas session proposed three (sections, what flair adds to them, moments). Mine: two, since which recording plays in a section that comes back is chosen with the section, not after it.
  - Prepare and Master stay one run: they are short already.
  - The edits are the stage's, shared by its runs. So are the turns: a later run has what the ones before left, and never fewer than twenty.
  - To the user it is one stage: one status, one checkpoint, one summary. A line in the chat says when one run hands over to the next.
  - A stage that is run again with the user's words after it finished is one run.
- **`routine`: the app does routine work without the model.**
  - Before a run it measures every track, and in Arrange every recording with its tempo and key, and puts a line for each into the first message. The same numbers `measure` gives.
  - When Prepare or Arrange is finished it gives a short fade (10 ms) to every clip that is cut in the middle of its recording and has none there. One step with its reason, undone like any other. The model is told not to spend edits on it. (The two runs set 27 and 74 fades by hand.)
  - **Not built, and why:** a first rough balance of levels by the app. In the two runs the model moved two and three faders in all of Mix, so there is next to nothing to save; and a balance worked out by a rule would replace the one the song came with, which is the user's. Trims of silence: neither run made one.
- **`short`: things are said once, and shorter.**
  - The model sees `T3` for a track and `C12` for a clip in place of sixteen characters. What it sends is turned back before a tool sees it (`packages/agent/src/handles.ts`); the engine, the project and the run's own record never hold a handle. A name or a sentence for the user is never turned.
  - The rules no longer say "`get_project` first": they say the first message holds the project.
  - A stage already gets only its own tools. The list of parts was left as it is: its names are short.
- **`light`: Prepare and Master think at medium**, whatever the user chose above it. Arrange and Mix think as the user chose, and the model is the user's choice in every stage. Mine: less thinking, not a smaller model, so that the owner's earlier decision (the user chooses the model) stands untouched.

Also in `v4`, with no switch: the rules name the stage they are for. They said "You are the mixing agent" in all four.

## Where the switches are

- In the app they are **off**. `GK_SAVE=all` (or names with commas) in the environment turns them on for a trial. How they show in Settings, and which are on for everyone, is for after the compare.
- `progress.json` of a project has two new fields for a stage (`step`, `handover`). A file without them is read as before.

## The compare

`out/compare-runs.mts <before> <after>` (with the other real-run scripts, not in git) lays two runs side by side from the files they left: per stage the turns, calls, minutes, the four counts of tokens, edits kept and taken back, the stage's own checks, problems, and the final measurements.

- **Still the owner's:** a real run with the switches on is 5 to 6 million tokens of their plan, so it is started on their word. And the ear: numbers say what was spent, not whether the song is as good.
- A run of the same song and settings from the same day, without the switches, can stand as the "before".
