# 7. The agent: tools, stages, runs

Date: started 2026-12-30. Status: **open**, filled in step by step through M6. SPEC section 9 says what the agent is and what must hold. This file records the choices it leaves open. The owner asked for the work to go on without stopping for approvals, so every choice here is **mine, and yours to change**.

## 1. Where it is

`packages/agent` holds the tools, the stages and a run. It reaches the engine only through the commands of `packages/protocol`, as `source: "agent"` with the run's id. The app's main process holds one `Director` per open project (`apps/desktop/src/agent-host.ts`); the window is told where the work stands and says what the user pressed. The window never names a command for the AI and never sees the model's side.

## 2. The tools

Twelve at most in a stage, not the "about 20 to 25" SPEC expected: `get_project`, `get_track`, `get_effect`, `measure`, `compare`, `get_actions`, the edit tools of the stage (`edit_mix`, `edit_plugins`, `edit_automation`, `edit_clips`, `edit_sections`), `ask_user`, `finish_stage`. One `measure` with a `what` does the work of several measuring tools, and one edit tool takes any of its stage's commands. Fewer tools are fewer ways to pick the wrong one. The descriptions of the commands are made from `protocol.json`, so they cannot drift from the engine.

Which commands a stage may use is a table in `stages.ts`, checked in the tool and not left to the prompt. Transport, export, history and locks are in no table. Prepare has the EQ and the gate only. Master may change the master track only.

## 3. A goal for every edit

An edit names one measured number and the way it should move: up, down, or to a target. The tool measures it before and after. Worse (by more than a small slack) means the step is taken back with `history.undo`, and the model is told. "No change" is kept and said. This is SPEC's "measures the goal before and after and reverts if worse", made exact:

- The measures are: integrated loudness, loudest short-term loudness, loudness range, true peak, crest factor, the level of one third-octave band, what is lost in mono, correlation, masking of one track by another, and the number of problems found.
- The step is taken back only if the project is still at the revision the step made. If someone else changed it meanwhile, the model is told the edit stands.
- Every edit carries `baseRevision`. A CONFLICT is told to the model, which reads the project again.

## 4. Small moves

SPEC: EQ within 6 dB and at most 6 dB of compression per stage unless a reason is given. An EQ gain is read from the command. Compression cannot be read from a command, so it is estimated: how far the track's peak is over the threshold, times what the ratio takes off, times the mix. It is a rough upper figure. A limiter is not counted as compression: bringing a master to its target is its job. Beyond either line the edit needs `why_further`, which is shown with the step.

## 5. Finishing

`finish_stage` measures what the stage must have reached: nothing clips; before the master, the mix peaks at or under −3 dBTP; at the master, loudness within 0.5 LU of the target and true peak under the ceiling. While one is off the stage is not finished, unless the model says what could not be reached, which is then shown as such. A summary that says how it "sounds" is sent back: the model has not heard it. `needs_ear` has to name at least one thing a person should listen for.

## 6. Limits, stop, feedback, resume

Limits are counted in the tools: 40 edits a stage, 5 tries at one goal, 80 answers a run. Stop is an abort signal; the edit under way ends whole, kept or taken back. Words written while a run works go out with the next tool result. `ask_user` ends the run. Resume is a new run of the same stage that is given the project as it stands, what was done so far and what the user said.

Where the work stands is kept in `<project>/runs/progress.json`, beside the file each run leaves with everything that was sent. It is not in the project file: it is the app's memory of the AI's work, not part of the song, and a project opened in an older build is not troubled by it.

## 7. Stages and checkpoints

"Before the AI" is taken at the first start, and "After <Stage>" each time a stage finishes, in both modes. Going back to before a stage is `history.restore` to the checkpoint before it; that stage and the later ones are to do again. Arrange is left out until M7.

## 8. Claude Code

The app looks for `claude` on the PATH and then in the places it is usually installed. `GK_CLAUDE_COMMAND` names it outright. It is looked for, and asked whether it is signed in, only when the user opens the brief or starts a run. The app shows no login of its own and keeps nothing of it. Turns and tokens are shown, never money.

## 9. Where the window departs from the drawing

- The brief is a page over the main window, opened from the agent panel, not a step between the import report and the window. A project can be opened in many ways, and the brief can be changed later.
- A paused stage offers Resume, with Approve off. The drawing's "Stop here" is left out: nothing says what it would do that pausing has not done.
- Compare A/B stays beside Start when nothing runs; the button for the brief is under the brief.
- "Approve preparation", not "Approve prepare".

## 10. What is not there

- No polarity switch: Prepare can report inverted polarity and cannot put it right.
- No custom place for `claude` in Settings yet, only the environment variable.
- The evaluation of SPEC section 16 on real songs, with blind listening. What makes it is there (section 11). It needs songs to be downloaded, runs on the owner's Claude login, and people to listen.

## 11. The evaluation

`packages/agent/src/evaluate.ts`, run by `evaluate-cli.ts`. For each song, a folder with one file a track:

- **The baseline**: every audio track's fader is set so that all are equally loud (low enough that their sum has room), and a limiter on the master is given the gain that brings the mix to the target.
- **The agent**: a fresh project from the same files, and the stages run without stopping.
- **Measured of both**: loudness and true peak against the target; how much the lead is covered by the track that covers it most; the most any band loses in mono; clipping, silence and the like. SPEC's four measured criteria are answered yes or no for each song.
- **To listen to**: both are exported as `<song> X.wav` and `<song> Y.wav`. Which is the agent's is left to chance and written to `key.json`, apart from the report.

The lead is the track named with `--lead`, or the first whose name says voice or lead. A song without one has no answer to "lower masking of the lead".

A scripted model stands in for Claude where no login is to be used (`scripted.ts`). It measures, lowers every fader if the mix has no room, turns down what covers the lead most, and puts a limiter on the master. It proves the way through, and nothing about the agent's judgement.

## 12. Arrange (M7)

- **A new command, `section.choose`**: which variant of a part plays in a section, or none. The project format had a place for the choice and no command to fill it. It records the choice and places nothing: the clip is put there with `clip.add`, in the same step. A variant of a linked set brings the others of its set, each for its own part. This is a change to the command layer, made without asking first, as the owner said to go on.
- **The stage runs when the user says so.** The brief asks: keep the arrangement (no Arrange stage, the default), improve it, or build a new one. The choice stands once Arrange or a later stage has begun.
- **`get_parts`** lists the parts with their variants, the track that plays each, which variant is chosen where, and what is used nowhere.
- **The stretch limit is 8% either way**, held in the tool like the other small moves: beyond it an edit needs `why_further`.
- **Finishing**: every bar from the first has a section, no section is silent, and every choice has a clip of that recording beginning in its section on the part's track. The variants left unused are listed by the app, not left to the model to remember. The same variant in every section, where there are others, is said and does not hold the stage up.
- **Not there**: key matching is left to the model, from what `measure` says of a file; nothing checks that the keys of what plays together agree. Crossfades are fades on both clips at a join, not one crossfade object. A part without a track of its own cannot be placed.
- **An empty timeline.** A Live Set with only Session View clips comes in as parts with variants and nothing on the timeline. Prepare then has nothing to measure and says so instead of failing; the Mix stage holds the headroom afterwards. Arrange's first edits are measured against nothing: such an edit stands if what it made can be measured.
- **Both halves of M7's check run with a scripted model that arranges by the book**: a folder with four roles and three recordings each, and a made-up Live Set with only Session View clips. Neither has met a real model.
