# 3. Tracktion Engine and Electron: keep or replace

Date: started 2026-12-28. Status: **open**. M2 ends with the decision. Until then this file collects what M2 measures, step by step, so the decision rests on facts and not on memory.

## The question

SPEC section 15, M2: decide and write down whether Tracktion Engine (in a separate engine process) and Electron (for the interface) stay, or what replaces them.

## Where it was checked

One Windows 11 PC by hand, and GitHub's runners (`windows-2022`, `macos-15`, `ubuntu-24.04`) in CI. The owner has no Mac or Linux machine to hand, so on those two systems nothing is heard or looked at by a person. What that leaves open is listed at the end.

## Findings so far

### Step 1: the engine builds and renders

- **Versions.** Tracktion Engine v3.2.0 (tag of 2025-05-15, the newest), with the JUCE commit it pins: 8.0.6. Its `develop` branch needs an unreleased JUCE, so it is not used. JUCE's newest release is 9.0.7; Tracktion Engine has no release for it.
- **It builds as a console program** with CMake 4.5.2 and Visual Studio Build Tools 2022 (MSVC 19.44) on Windows. No Projucer, no GUI application object. The program is about 17 MB with the runtime built in.
- **It still pulls in JUCE's GUI modules.** `tracktion_engine` depends on `juce_gui_extra`, also in a program with no window. On Linux that means X11 and FreeType development packages at build time.
- **JUCE is fetched over SSH by Tracktion's own `.gitmodules`.** Anyone without a GitHub SSH key, CI included, needs `git config url."https://github.com/".insteadOf "git@github.com:"` first.
- **A file on one empty track renders back sample for sample** (stereo and mono, 44.1 and 48 kHz, 32-bit float), once two things were found:
  1. *Tracktion's default clip reader is two samples late.* A new clip uses a "proxy" reader by default, and its interpolator's delay is not taken off again. With `useProxyFile = false` (set for all new clips in the engine's `EngineBehaviour`) the result is exact. What that setting costs when clips are stretched is a question for M3.
  2. *Tracktion keeps what it read of an audio file, by path.* When a file is rewritten under the same name while the engine runs, the next render plays the old audio. `AudioFileManager::validateFile` refreshes the sample rate and length, not the audio. Rule for the project format: an audio file never changes in place; changed audio gets a new name. The engine refuses a file whose size or time has changed since it first used it.
- **`Engine::getVersion()` in v3.2.0 answers "v3.1.0".** The engine reads the version from the submodule's `VERSION.md` instead.
- **The VST3 SDK inside JUCE 8.0.6 is 3.7.12**, under the Steinberg licence or GPL-3.0. The MIT-licensed SDK (3.8) that SPEC mentions comes with a later JUCE. GPL-3.0 fits AGPL-3.0, so nothing is blocked.
- **Time stretch is off in this build.** Tracktion's choices are Elastique (proprietary), Rubber Band (GPL, not bundled), SoundTouch (LGPL, bundled) and, on `develop` only, Signalsmith (MIT). Choosing is M3's job.

- **CI.** Linux (`ubuntu-24.04`, GCC): builds and passes in about 6 minutes, most of it compiling Tracktion Engine and JUCE. Windows (`windows-2022`): builds; one test failed there for the reason in the next point and was changed. macOS: see "GitHub's macOS runners" below.
- **On Windows the engine keeps audio files open.** In CI the test that rewrites a file the engine had rendered could not replace it: the system refused. So besides the rule above, nothing else can replace a project's audio file while the engine runs.

### Step 2: the link (JSON-RPC over a WebSocket)

- **Boost.Beast 1.93.0** carries the WebSocket, with Asio. Headers only: CMake fetches Boost's release archive (55 MB, checksum pinned) and builds nothing of it. The server refuses a client before the handshake is answered: 403 for an origin that is not on the list, 401 for a missing or wrong token. It listens on 127.0.0.1 only, on a port the system picks.
- **The token reaches the engine on its input**, as the first line, never as an argument. The engine answers with one line of JSON carrying the port. When its input closes, the engine quits: it can't outlive the app.
- **Node's built-in WebSocket is enough for the app's side.** Node 24 can send the `Authorization` header (an addition of Node's own: a browser can't), and it sends no `Origin`. No `ws` package is needed.
- **Tracktion Engine plays without a sound card.** Its "hosted device" lets a thread of ours ask for audio at the speed a sound card would. CI uses that (`--device clock`), so play, stop, position and meters are tested on every system without hardware.
- **Tracktion stops playback by itself when it rebuilds its device list**, and it does that a few milliseconds after the first playback context of a session is made (it enables a MIDI output, which schedules a rescan). `play` right after `load` was lost in about one run in three. The engine now keeps the intent itself: 20 times a second it checks that what should be playing is, and starts it again if not. The real command layer (M3) must keep this, or find the device events and wait for them.
- **With the system's devices, Tracktion opens MIDI ports too.** On the test PC it opened a hardware MIDI input and output, and failed on Windows' built-in synth. Groovekeeper v1 has no MIDI: M3 should switch that off.
- **The reported position lags the audio.** For the first 150 to 200 ms after `play` the position still reads the start, while the meter already shows level. It is the transport's own display value. Anything that needs sample-accurate time must not use it.
- **Playback runs on past the end of the file.** Stopping at the end is the engine's job to add.
- **The test PC had no sound output during this step** (Windows listed no active endpoint). The engine reports that with what it found, and `play` fails with the reason. Hearing sound from the engine on Windows is still open: see the list at the end.

### Step 3: the Electron shell and the kill test

- **Electron 45.8.2** (Chromium and Node 24.24). Its main process runs TypeScript files as they are: Node removes the types. No build step was needed for the test window.
- **The test window is locked down** as SPEC section 3 asks: `contextIsolation` on, `nodeIntegration` off, sandboxed. The page gets six functions through a preload script and nothing of Node. It can't open a window or go to another address. A test reads these settings back from the running app.
- **Killing the engine does not touch the window.** The app notices through either of two signs (the process ended, the connection closed), starts a new engine, loads the file again and says so. In the test the engine was back 65 ms after the kill, on `--device clock` with no plugins. A real sound card and plugins will add to that; SPEC's target is 10 seconds.
- **The engine does not outlive the app**, also when the app is killed: the engine quits when its input closes. A test checks that the process is gone.
- **An engine that keeps dying is not restarted for ever.** After 5 outages in a minute the app stops and says so.
- **Two traps found:**
  1. In an ES module main file, `await app.whenReady()` at the top level never returns. Electron holds the ready event until the main file has finished loading. The app hung without any message.
  2. A sandboxed preload script has to be CommonJS, and it can't be TypeScript without a build step.
- **Playwright's Electron support works** (playwright-core 1.66.1, marked experimental by its authors). One limit met: after the page tries to navigate and the app stops it, Playwright can no longer drive that page.
- **`ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are dropped** from the app's environment before anything else runs, with a test.

### Step 4: a VST3 plugin in the engine

Checked two ways. In CI and in the tests: "GK Test Gain", a small plugin built from this repository (`engine/tests/test_plugin`), which halves the signal. On Windows also with a third-party plugin: CHOW Tape Model, as installed on the test PC.

- **Scan.** Each plugin is looked at in a process of its own: the engine runs itself with `--scan-plugin`. One that hangs is stopped after a time limit; one that crashes ends only that process. Both are listed as failed, with the reason, and the scan goes on. The tests make the test plugin hang and die on purpose.
- **A scan may run none of the plugin's code.** A VST3 can carry a description file (`moduleinfo.json`), and JUCE reads that instead of loading the plugin. Measured: the test plugin, set to hang when loaded, was still found in 54 ms. So a clean scan does not show that such a plugin loads: its code first runs inside the engine, when the plugin is put on a track. CHOW Tape Model carries no such file; its scan ran its code and took 0.35 s.
- **Load and process.** The test plugin on the track: the render comes back at exactly half (error below 0.000001), and exactly as before once it is taken off. Over the link the meter goes from -6.0 to -12.0 dBFS and back while the engine keeps playing. CHOW Tape Model loaded in 50 ms with 56 parameters; the same tone read -8.2 dBFS through it and -6.0 without.
- **The plugin's own window.** The engine opens it as a window of the engine process. The app's window does not hold it. CHOW Tape Model's window opened at 722 by 648; Windows lists it as a window of the engine. It took 1.3 to 1.5 s to open. **Nobody has looked at it**: the checks read its size and title, not its picture.
- **A plugin that crashes while it plays takes the engine with it**, and only the engine. A test does this: the engine ends, the app's connection closes, and step 3's restart takes over. What M3 has to add: remember which plugin was being loaded or was playing when the engine died, and leave it off at the restart. Without that, a bad plugin in a project makes the engine die at every start.
- **The scan blocks the engine** while it runs: no other command is answered and no meter is sent. Fine for this test; in M3 the scan has to run beside the engine's thread.
- **Tracktion writes a settings file** in the user's profile by default (on Windows `AppData\Roaming\Groovekeeper\Settings.xml`), holding sound and MIDI device settings, with the names of the machine's MIDI ports. The engine now keeps no settings between runs, so every run starts the same. Where settings live is M3's decision.
- **Paths.** The engine's arguments are read as UTF-8 on every system now. Before, a path with letters outside the Windows code page would have arrived damaged.

### Step 5: one agent run

A model was given three tools on the engine (measure the level, set the track's gain, finish) and one task: bring a track to -18 dBFS RMS, within 0.5 dB. The run goes through KeeperKit 0.12.0's tool loop.

- **On the owner's own Claude login** (Claude Code 2.1.358, model `sonnet`, one run on 2026-12-28): measure (-9.04), set the gain to -8.96 dB, measure (-18.00), finish. Four answers, 6.5 seconds. The level measured after the run, by our code and not by the model: -18.00 dBFS RMS. At list price the run would be $0.015; on a plan nothing is charged for a run. The plan's weekly limit stood at its warning level.
- **In CI the same run uses a scripted model** (KeeperKit's `fake` backend). The tools and the engine are real.
- **The app never saw a credential.** The CLI runs on its own login. KeeperKit serves the tools to it on 127.0.0.1 with a token made for the run, and API keys in the environment are ignored.
- **The model's word is not the result.** `finish_task` is refused until something was measured after the last change, and the level is measured once more after the run. A test has a model claim success at the wrong level: the run is marked as not having reached its target.
- **KeeperKit holds a call against the tool's schema itself.** A gain outside the range is answered without the tool running.
- **npm 12 and KeeperKit.** KeeperKit is installed from a tarball on GitHub, which npm 12 refuses by default. `.npmrc` has `allow-remote=root`: only the URLs in this repository's own package files are allowed.
- **Nothing was missing in KeeperKit** for this run.

### GitHub's macOS runners

Jobs on `macos-15` often wait 15 minutes for a runner and are then cancelled without having started. It happened to most macOS jobs on 2026-12-28, in this repository and in KeeperKit. A cancelled job says nothing about the code; it is run again. If this goes on, macOS is checked late and rarely, which matters for the decision: macOS is the system nobody here can check by hand.

## Still to do before deciding

- Step 6 of the M2 plan, the Live Set reader, is in its own pull request.
- Read the licences of the libraries bundled inside Tracktion Engine and JUCE one by one (see `THIRD_PARTY.md`).

## By-hand checks that stay open on macOS and Linux

To be completed at the end of M2. Known already: nobody hears the sound output or sees a plugin's window on those two systems.
