# 0011: Installers (M8)

SPEC, M8: "installers, signing on Windows and macOS, AppImage and Flatpak or .deb on Linux". This is the installers for Windows and Linux. Signing waits for certificates from the owner, and macOS for the owner's word. `docs/release.md` says how to make them.

The choices here are mine, and the owner's to change.

## The tool: electron-builder

electron-builder 26.18.0 (MIT) makes all three: the Windows setup program, the AppImage and the .deb. The other way was Electron's own packager for the folder and a tool for each kind of installer, written out by hand. One tool that is widely used is less of our own to keep working, and it can sign and make macOS builds when those are wanted.

It brings about 250 packages into the lock file. None is shipped. Two of them carry licences the project had not met: the Python Software Foundation's (argparse) and the WTFPL (truncate-utf8-bytes). Both allow everything; they are on the accepted list with what was read.

## The main process as one file

From the repository, Electron runs the main process straight from its TypeScript sources, across `apps/desktop` and three packages, with `node_modules` at the top. An installed app has none of that. So the main process is built into one JavaScript file with everything it imports inside, and the app's own `package.json` names no dependencies. The tool then has nothing to collect.

`packages/agent` reads its prompts and the schema of the commands from beside its sources. The one file sits at the same place in a folder laid out the same way (`agent/src/main.js`, `agent/prompts`, `protocol/schema`), so those reads work unchanged. The other way was to build the texts into the file, which the sources would then have to be written for, and Electron could no longer run them as they are.

## The engine comes with the app, and no other is taken

The engine program is put beside the app, in the program's resources. An installed app starts that one only. `GK_ENGINE`, which names another engine when the app is run from the repository, is not read: something in a person's environment should not be able to put another program in the engine's place.

The other switches the tests use still work in an installed app (the clock in place of a sound card, where projects go, where plugins are looked for, the doors for tests). That is how CI can start it.

## What CI holds

After the tests, the `engine` job makes the installers for its system, runs one as a person would (the setup program on Windows, the .deb on Linux), and starts the app that was installed: it has to come up with the engine that came with it, open a project that plays, and run a stage of the AI with a scripted model. That shows the pieces found each other and that the installer puts them where they work. A build machine is not a fresh computer, and the AppImage is made and not started.

## Smaller choices

- **Windows:** installed for the person who runs it, without administrator rights, with the licence shown and the folder open to choose.
- **The app's id:** `io.github.thomassidor.groovekeeper`. It should be one the owner controls, and settled before the first release.
- **Who a .deb says keeps it:** "Groovekeeper", at the GitHub address that takes no mail. A .deb must name someone.
- **The version** is the one in `apps/desktop/package.json`, `0.0.0`. Naming a release is the owner's.
- **What the .deb asks of the system:** what Electron needs, as the tool lists it, and for the engine sound (ALSA) and the two libraries JUCE draws text with. Naming the engine's replaces the tool's own list, so both are written out in `scripts/package.mjs`. The first .deb that CI made had only the engine's three: that was caught by reading the tool, before anyone installed it.

## Not done

Signing, macOS, updates from inside the app, a Flatpak, a run of an installer on a fresh computer, a start of the AppImage, and building the Linux ones on an older system so that they run on more. `docs/release.md` lists them with what each needs.
