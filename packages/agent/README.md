# @groovekeeper/agent

M2's agent probe. One run: a model measures a track, changes its gain, measures again and finishes. It shows that
[KeeperKit](https://github.com/thomassidor/keeperkit)'s tool loop can drive the engine. The agent proper starts in M6;
these three tools sit on the engine's `probe.` methods and go when those go.

```sh
node packages/agent/src/cli.ts --backend fake    # a scripted model: no login, no network
node packages/agent/src/cli.ts                   # your own Claude Code login
```

Both need the engine built (`engine/CMakeLists.txt`). The engine runs without a sound card: nothing is heard.

The run on your own login uses a little of your Claude plan (about a cent and a half at list price). Run it from a
plain terminal, with the `claude` CLI installed and signed in. The app never sees your credentials: the CLI runs on
its own login, and reaches only these three tools.

What the run may not do is decided here, not by the model:

- `finish_task` is refused until something has been measured after the last change.
- The level is measured once more after the run. That reading, not the model's summary, says whether the target was
  reached.
- A run of more than 20 tool calls is stopped.
