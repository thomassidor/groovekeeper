# 3. Tracktion Engine and Electron: keep or replace

Date: 2026-12-28. Status: **proposed**. The owner reads it; with their yes it is accepted and M3 builds on it.

## Decision

**Keep both.** Tracktion Engine v3.2.0 with JUCE 8.0.6 stays as the engine, in its own process. Electron stays as the shell.

Neither failed a probe. Everything M2 set out to show works on Windows by hand, and on Windows, Linux and macOS in CI (macOS as far as CI can tell: see "What CI found on Linux and macOS"). Each has costs, listed below with what was measured. Two things are not known yet and could still change the picture: how macOS behaves beyond CI, and what a person sees and hears (see "Checks that stay open").

### Why Tracktion Engine stays

- It does what M2 asked of it: builds as a console program, renders a file back sample for sample, plays without a sound card, hosts a third-party VST3 and opens its window, and measures a gain change exactly (steps 1, 2, 4 and 5 below).
- Its faults so far are of one kind: defaults made for a different sort of program. A late clip reader, playback stopped by a device rescan, MIDI ports opened, a settings file written, a wrong version string. Each was found in hours, has a way around it in our code, and has a test.
- What replacing it would mean: JUCE alone gives audio devices, file formats and plugin hosting, but no tracks, clips, tempo map, automation, rendering or time stretch. Writing those is most of an engine, and it is the part SPEC section 3 chose Tracktion Engine to avoid.

What it costs:

- **We are tied to its release rhythm.** v3.2.0 is from May 2025 and is the newest release. It pins JUCE 8.0.6; JUCE itself is at 9. So the VST3 SDK is 3.7.12 under GPL-3.0, not the MIT one. That fits AGPL-3.0, so nothing is blocked, but fixes in newer JUCE reach us only through a new Tracktion release or by moving to its `develop` branch.
- **Its defaults have to be watched.** The list above will grow in M3. The rule that came out of M2: every Tracktion default we rely on gets a test, as the two-sample delay has.
- **It brings JUCE's GUI modules into a program with no window of its own**, and with them X11 and FreeType at build time on Linux.
- **It keeps audio files by path** and, on Windows, open. The project format has to live with "an audio file never changes in place".

What would change the decision: a fault in rendering or timing that can't be worked around from outside Tracktion's code; or no release for a JUCE version that a system update makes necessary.

### Why Electron stays

- It does what M2 asked: a locked-down window, a main process that starts and supervises the engine, and an engine that can be killed without the window noticing more than a status line. The engine was back 65 ms after the kill.
- It is one browser engine on all three systems. The alternative that was looked at, Tauri, draws with the system's own web view: WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux. The interface of M1 is drawn by hand (waveforms, meters, a timeline), and the owner has no Mac or Linux machine. With three engines, two of them would be seen by nobody. With Electron, what is seen on Windows is what the others draw.
- Its main process runs our TypeScript as it is, and Playwright can drive the whole app in CI.

What it costs:

- **Size.** The unpacked program is 358 MB on Windows before our own files. The engine adds 18 MB.
- **A new Chromium every few weeks.** The version is pinned and has to be moved on purpose, for security fixes above all.
- **Playwright's Electron support is marked experimental.** It worked, with one limit (below). If it breaks with a new Electron, the tests of the main process still stand.

What would change the decision: nothing measured so far points that way.

### What M3 inherits from M2

Each of these is described under its step below.

1. Keep the "should be playing" watch, or wait for Tracktion's device events instead.
2. Switch off MIDI devices: v1 has none.
3. Stop at the end of the material.
4. Don't use the transport's display position where samples matter.
5. Run the plugin scan beside the engine's thread.
6. Remember which plugin was loading or playing when the engine died, and leave it off at the restart.
7. Decide where settings and the list of scanned plugins live.
8. Choose the time stretch library.
9. `probe.` methods, `packages/agent`'s three tools and the test window are thrown away as the real ones arrive.

## Checks that stay open

Nobody has done these. They need a person, and for macOS and Linux a machine the owner does not have.

| What | Windows | macOS | Linux |
|---|---|---|---|
| Sound is heard from the engine | **Open.** The test PC had no active sound output on 2026-12-28; the engine reported that correctly | Open | Open |
| A plugin's window looks right and can be used | **Open.** It opens, with the right size and title; nobody looked | Open | Open |
| The plugin window sits sensibly beside the app's window (focus, stacking) | Open | Open | Open |
| A third-party plugin loads | Done: CHOW Tape Model | Open: only the test plugin, in CI | Open: only the test plugin, in CI |
| The app's window is seen | Open: driven by tests only | Open | Open |
| The engine as a console program can open a plugin window at all | Done | CI only: see step 4 | CI only, under a virtual display |
| A run on a real Claude login | Done | Open | Open |
| Meters arrive 20 times a second | Done: 19 or 20, counted by the test | **Open.** 7 to 10 a second on GitHub's Macs, see "What CI found" | CI only: 20 |

M2's plan named one risk above the others: on macOS a console program may not be allowed to show a window properly, and the engine would then have to be an app bundle. CI can say whether the window opens. It can't say whether it comes to the front, takes the keyboard, or shows in the Dock. That stays open until someone tries it on a Mac.

## The facts, step by step

What M2 measured. The decision above rests on these.

### The question

SPEC section 15, M2: decide and write down whether Tracktion Engine (in a separate engine process) and Electron (for the interface) stay, or what replaces them.

### Where it was checked

One Windows 11 PC by hand, and GitHub's runners (`windows-2022`, `macos-15`, `ubuntu-24.04`) in CI. The owner has no Mac or Linux machine to hand, so on those two systems nothing is heard or looked at by a person.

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

### Step 6: reading real Live Sets

Not about the engine or the shell, but it bears on M3 and M4. `packages/ableton-import` reads a Live Set where it lies and prints what it holds and what can't be carried over. It was run on four of the owner's Sets, made with Live 11 and Live 12. Nothing of them is in the repository: the tests use made-up Sets.

- **A Set is gzipped XML** and can be read as a stream, without holding it all in memory.
- **The format moves between versions.** Live 12 renamed the master track's element. The reader goes by the version the file states and lists what it does not know, by element name, so a new Live shows up as a list and not as a crash.
- **Sample paths can't be trusted.** The absolute paths in a Set were stale. Only the path relative to the project folder resolved. Some Sets also use samples from outside their project folder, which an import has to collect or report.
- **Nearly every audio clip in the Sets tried was warped.** An import that can't time stretch would carry over almost nothing as it sounds. That makes M3's choice of a time stretch library a precondition for M4, not a detail.
- **The reader looks for samples only inside the project folder**, or in a folder the user names, and stops when a Set unpacks to more than a set size.

### GitHub's macOS runners

Jobs on `macos-15` often wait 15 minutes for a runner and are then cancelled without having started. It happened to most macOS jobs on 2026-12-28, in this repository and in KeeperKit. A cancelled job says nothing about the code; it is run again. If this goes on, macOS is checked late and rarely, which matters for the decision: macOS is the system nobody here can check by hand.

### What CI found on Linux and macOS

None of these showed on Windows. Each was found by a test failing or crashing in CI, and each is fixed or written down here.

- **Linux: Xlib has to be prepared by the engine itself.** JUCE prepares it only for a program built as a JUCE application. The engine has its own `main`, so before anything talks to the X server it calls `XInitThreads` (plugins bring threads of their own) and sets an error handler (Xlib's own ends the program on any error, and harmless ones are common: a window that closed a moment ago). Without this the plugin test crashed.
- **Linux: a fault in JUCE 8.0.6's VST3 host**, when a plugin is taken away while two of its file descriptors are ready. Patched with the fix that later JUCE has (`engine/patches`, listed in `THIRD_PARTY.md`).
- **macOS: the application object has to be made by the engine itself.** JUCE's message loop on macOS is that object's loop. Without it the loop came back at once and nothing that was posted ever ran.
- **macOS: playing begins about half a second after it is asked for** on the CI machines. Tests wait for the first levels before they count.
- **macOS: the meters come 7 to 10 times a second on GitHub's Macs, not 20.** Counted from the first meter on, so it is not the slow start. The engine now tells macOS that it must not be put to sleep and needs its timers on time (`engine/src/exact_timers.cpp`), which is right for an audio engine in any case, but the count stayed at 8. The cause is not known. The test accepts 4 or more on macOS and prints what it counted. **Whether a real Mac gives 20 is open**, and it matters: the meters and the playhead are what M4 draws from.
- **macOS: "-0.00 dB".** The agent run measures a gain and prints it. A value a hair below zero printed with a minus sign on macOS, and the test that reads the line failed. Printed as 0.00 now.

### macOS on 2026-12-29: Intel instead of Apple Silicon, once

For most of the night the last two fixes above did not run on `macos-15`: its engine job was cancelled before it started ("Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times"). To see whether they compile and pass at all, the same commit was run once on `macos-15-intel`, from a branch made for that and not merged (pull request 11). It built and passed: 39 tests, 8 meters a second.

In the morning the `macos-15` machines came back, a few at a time, and the same jobs passed there: 10 meters a second on one run, 7 on another. The pinned image stays `macos-15`.
