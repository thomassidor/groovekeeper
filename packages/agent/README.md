# @groovekeeper/agent

The agent: what a model works on a project with, and what holds whatever the model does.

It runs on [KeeperKit](https://github.com/thomassidor/keeperkit)'s tool loop: on your own Claude Code login
(`claude-code`), on the Claude API (`api`), or, in tests, on a scripted model (`fake`). The model reaches only these
tools. It gets no sound: only names, the project's structure and what the engine measures.

| File | What is in it |
|---|---|
| `src/stages.ts` | The stages, the commands each may use, the limits, the master targets |
| `prompts/v1/` | What the model is told: `system.md`, and one file per stage. A change is a new folder |
| `src/session.ts` | The tools of one stage, and the rules they keep |
| `src/measure.ts` | Measuring through the engine, and what a goal is |
| `src/say.ts` | The project and the measurements as short text for a model |
| `src/protocol-text.ts` | The engine's commands in words, made from `packages/protocol/schema/protocol.json` |
| `src/run.ts` | One run of one stage, and the file it leaves in the project's `runs` folder |
| `src/director.ts` | The stages one after another: approve, say, stop, resume, go back |

## The tools

`get_project`, `get_track`, `get_effect`, `measure`, `compare`, `get_actions`, the edit tools (`edit_mix`,
`edit_plugins`, `edit_automation`, `edit_clips`, `edit_sections`: those the stage has), `ask_user`, `finish_stage`.

An edit is a list of the engine's commands applied as one step, with a `reason` for the person watching and a `goal`:
one measured number and the way it should move. The tool measures that number before and after.

## What holds, whatever the model sends

- A stage has only its own tools, and each edit tool only its own commands. Transport, export, history and locks are
  in none of them. Prepare has the EQ and the gate; Master changes the master track only.
- An edit that made its own goal worse is taken back, and the model is told.
- Small moves: an EQ gain beyond 6 dB, or a compressor that would take off more than 6 dB at the loudest moment, is
  refused unless the edit says why it needs more.
- At most 40 edits in a stage, 5 at one goal, 80 answers of the model in a run. The user can change the first and the
  last.
- A track the user marked "leave as is" can be measured and not changed: the engine refuses.
- `finish_stage` measures what the stage has to have reached (headroom, the loudness target, the ceiling) and does not
  finish while that is off, unless the model says what could not be reached. A summary that says how it "sounds" is
  sent back: the model has not heard it.
- What the user says during a run goes out with the next tool result. A question ends the run; its answer starts the
  next one.
- Stop lets the edit under way end whole, kept or taken back, and nothing comes after it.

## Trying it

```sh
GK_ENGINE_REQUIRED=1 npx vitest run packages/agent
```

The tests run the tools and whole runs against the real engine with a scripted model: no login, no network.

`src/level-run.ts` and `src/cli.ts` are the probe of milestone 2: one run that sets a track's level, on the engine's
`probe.` methods. `node packages/agent/src/cli.ts` runs it on your own Claude Code login, which uses a little of your
plan.
