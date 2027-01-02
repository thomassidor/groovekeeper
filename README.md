# Groovekeeper

An AI-first DAW for Windows, macOS and Linux. You open an Ableton Live project or a folder of recordings and say what you want. An AI agent arranges, mixes and masters it with plugins and automation, while you watch, steer in words and approve each stage.

**Status: the engine, the window and the AI's stages are built; the stages have run on a real model in the app's window on Windows, with a script pressing its buttons, and nobody has listened to the results.** You can bring in an Ableton project or a folder of recordings, watch and hear the project, and export it. The stages (prepare, arrange, mix, master) run in the app on your own Claude Code or on an API key of yours, and an AI from outside can do the same work over MCP. The AI can also use VST3 plugins you have installed, once you switch them on. On 2027-01-01 the stages were run on Claude Code on real Live Sets, by a script that drives them as the app does, with the engine silent: every run reached its loudness target by measurement, and no song has been judged by ear. The window has not been watched during a real run, and the API key and MCP routes have not met the real services. CI makes installers for Windows and Linux; they are not signed and none has been released. Tested on Windows and Linux; macOS is not being tested at the moment.

| Milestone | What | Where |
|---|---|---|
| M0 | The tool loop the agent runs on | The separate KeeperKit repository |
| M1 | Visual identity and design system | Here: [the rules](docs/design.md), [the page that shows them, with every screen](docs/identity.html), [the plan](docs/plans/M1-identity.md). Done: approved by the owner on 2026-12-28 |
| M2 | The risky parts: an engine in its own process, the link to it, reading a Live Set | [Decisions](docs/decisions/0003-engine-and-shell.md). Done |
| M3 | The project format, the command layer, import | [Decisions](docs/decisions/0004-project-format-and-commands.md). Done |
| M4 | The watching view and the bundled effects | [Decisions](docs/decisions/0005-effects-and-watching-view.md). Built; waiting for the owner to watch its check |
| M5 | Analysis: how the agent "hears" | [Decisions](docs/decisions/0006-analysis.md). Built; its check on the EBU's own test files waits for someone to download them |
| M6 | Mix and master agent | [Decisions](docs/decisions/0007-agent.md). The tools, the stages, runs and the agent panel are built and tested with a scripted model. On 2027-01-01 Prepare, Mix and Master ran on Claude Code on real Live Sets and reached their targets by measurement, first from a script and then in the app's window. Its check, the evaluation on real songs with blind listening, is not done |
| M7 | Arrange agent | [Decisions](docs/decisions/0007-agent.md), section 12. Variants are chosen per section and the Arrange stage builds a song from them. Its check (a folder of four roles with three variants each, and a Live Set with only Session View clips) passes with a scripted model. On 2027-01-01 a real model built one arrangement, nine sections from the takes of a real Live Set; nobody has listened to it |
| M8 | MCP and release | Under way. Built: the MCP server for an AI from outside ([decisions](docs/decisions/0008-mcp.md), [how to switch it on](docs/mcp.md)), the API key backend, the [terms check](docs/decisions/0009-terms-check.md) and a [guide](docs/guide.md). Neither has met Claude Code or the Claude API. Installers for Windows and Linux are made in CI ([how](docs/release.md), [decisions](docs/decisions/0011-installers.md)); nobody has installed one on a clean computer. Not started: signing, which needs certificates |
| M9 | Your own plugins | [Decisions](docs/decisions/0010-own-plugins.md). Added after the first plan, on the owner's word: the AI uses VST3 plugins installed on the computer beside the bundled effects. Built: the app learns what a plugin's settings do by listening to it, the AI sets it, and, where you allow it for a plugin, the AI looks at pictures of its window. The settings for it were approved by the owner on 2026-12-31. Tested with a small plugin made for the tests and a scripted model. On 2027-01-01 eight real plugins were listened to, and a real model put three of them into a mix and set them by the texts they show. No real plugin's window has been looked at |

## Where things are

- [docs/SPEC.md](docs/SPEC.md): the build specification. It is the authority.
- [docs/design.md](docs/design.md): the design system's rules and decisions. [docs/identity.html](docs/identity.html) shows them; open it in a browser, it needs no network.
- [packages/design/](packages/design/): the design tokens (one JSON file, with generated CSS variables and TypeScript constants), the fonts and the icons.
- [engine/](engine/): the audio engine, a C++ program of its own (JUCE and Tracktion Engine). It owns the project and takes commands over a local WebSocket.
- [packages/protocol/](packages/protocol/): the commands, as one schema with generated types, and the client that sends them.
- [apps/desktop/](apps/desktop/): the app. An Electron main process that keeps the engine running, and the window.
- [packages/ableton-import/](packages/ableton-import/): reads an Ableton Live Set and makes a project of it. [packages/file-import/](packages/file-import/) does the same for a folder of recordings.
- [assets/brand/](assets/brand/): the mark, the wordmark and the app icons.
- [docs/plans/](docs/plans/): one plan per milestone.
- [docs/decisions/](docs/decisions/): choices that were made, with reasons.
- [THIRD_PARTY.md](THIRD_PARTY.md): everything in this repository that someone else made, with its licence.

## Checks

The checks need Node 22.13 or later and nothing else.

```
npm run check
```

This rebuilds nothing. It confirms that the generated files match their sources, that the identity page loads nothing from the network and uses only the tokens, that colours meet the contrast rules, and that the track colours stay apart under colour blindness. What each check covers is listed in [docs/design.md](docs/design.md).

`npm run build` regenerates the tokens, the brand files and `docs/identity.html` from their sources. Edit the sources, never the generated files.

The TypeScript packages need `npm ci` first. Then:

```
npm run typecheck
npm test
```

The tests open the app many times. Its windows are put beyond the edge of the screen and never come in front, so the computer can be used for other things meanwhile. `GK_WINDOWS_AWAY=0 npm test` shows them, to watch a test.

## Running it

The engine needs CMake 3.22 or later and a C++20 compiler. Its first build compiles JUCE and Tracktion Engine, which takes a while. On Linux, JUCE needs some system packages first: the workflow in [.github/workflows/ci.yml](.github/workflows/ci.yml) lists them.

Tracktion Engine names its JUCE submodule by an SSH address. Without an SSH key at GitHub, run `git -c url."https://github.com/".insteadOf="git@github.com:" submodule update --init --recursive` for the first line.

```
git submodule update --init --recursive
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build --config Release --parallel 4
npm ci
npx --no install-electron
npm start --workspace apps/desktop
```

The app starts on its welcome page. New projects are made in a folder called Groovekeeper in your documents.

On Windows, `node scripts/register-windows.mjs` puts a shortcut to this copy of the app on the desktop and has a double-click on a project's `.groovekeeper` file open it ([why there is such a file](docs/decisions/0018-a-file-to-open-a-project-by.md)). `--remove` takes both away.

`npm run installers` puts the app, Electron and the engine together as an installer for the system you are on. [docs/release.md](docs/release.md) says what comes out and what is still missing for a release.

`npm run demo:mix` shows the check of M4: a script of commands builds a mix of a made-up song while the window follows. Nothing is heard: it plays on a clock in place of the sound card.

The check of M5 is that loudness and true peak pass the EBU's own test signals. The tests make the signals that EBU Tech 3341 and Tech 3342 describe and hold the measurements to them. The EBU's files themselves are not in this repository. To run the check on them, download the "EBU loudness test set" from tech.ebu.ch, unpack it, and run the engine's tests with the folder named:

```
GK_EBU_TEST_SET=/path/to/ebu-loudness-test-set engine/build/Release/gk_project_tests "the EBU's own*"
```

## Licence

AGPL-3.0. See [LICENSE](LICENSE). Bundled fonts and icons keep their own licences, listed in [THIRD_PARTY.md](THIRD_PARTY.md).

Groovekeeper is not affiliated with or endorsed by Ableton, Anthropic or Steinberg.
