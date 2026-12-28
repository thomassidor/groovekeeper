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

*(macOS and Linux results from CI are added here when the runs are in.)*

## Still to do before deciding

- Steps 2 to 6 of the M2 plan: the WebSocket link, the Electron shell and the kill test, VST3 loading, the agent run, the Live Set reader.
- Read the licences of the libraries bundled inside Tracktion Engine and JUCE one by one (see `THIRD_PARTY.md`).

## By-hand checks that stay open on macOS and Linux

To be completed at the end of M2. Known already: nobody hears the sound output or sees a plugin's window on those two systems.
