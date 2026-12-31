# Making the installers

Groovekeeper is put together for the system the build runs on: Windows and Linux today. macOS is not made or tested until the owner says so.

## What is made

| System | What | Where it installs |
|---|---|---|
| Windows 10 and 11, 64-bit | `Groovekeeper-<version>-win-x64.exe`, a setup program (NSIS) | For the person who runs it, without administrator rights. The folder can be chosen. |
| Linux, 64-bit | `Groovekeeper-<version>-linux-x86_64.AppImage` | Nowhere: it is one file that runs. |
| Linux, 64-bit | `Groovekeeper-<version>-linux-amd64.deb` | `/opt/Groovekeeper`, with an entry in the menu. |

Each holds the app, Electron, and the engine program. Nothing else has to be installed to open, play and export a project. For the AI the person needs their own Claude Code, signed in, or their own API key, as `docs/guide.md` says.

## How

```
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build --config Release --parallel 4
npm ci
npm run installers
```

The installers are in `apps/desktop/dist/installers`, with the same app as a folder beside them (`win-unpacked` or `linux-unpacked`).

`npm run package` makes only the folder. `node scripts/package.mjs --plain` makes it without fetching anything: on Windows the program then keeps Electron's icon.

To make the installers, electron-builder fetches its own helpers once: NSIS on Windows, the AppImage runtime and the .deb packer on Linux. Electron itself is not fetched again: the one npm installed is used, which is the one the tests run.

## In CI

Every run of the `engine` job makes the installers for its system after the tests have passed, starts the app from the folder with a scripted model in place of Claude (`apps/desktop/test/packaged.test.ts`), and keeps the installers for 14 days as `installers-<system>`.

To try the folder yourself:

```
GK_PACKAGED=apps/desktop/dist/installers/win-unpacked/Groovekeeper.exe npx vitest run apps/desktop/test/packaged.test.ts
```

## Not signed

Nothing is signed, so:

- **Windows** shows "Windows protected your PC" when the setup program is started. "More info", then "Run anyway", goes on.
- **Linux** has no such check for an AppImage or a .deb that is opened by hand.

Signing needs things only the owner can get:

- **Windows:** a code-signing certificate in the owner's or a company's name, or an account with a signing service such as Azure Trusted Signing. It costs money and the name is checked by the issuer.
- **macOS**, when it is switched on again: membership of the Apple Developer Program, a "Developer ID Application" certificate, and notarization by Apple of every build.

With those, the certificate goes into the repository's secrets and `scripts/package.mjs` gets the settings for it. Neither is prepared.

## What a release still needs

- **A version.** The installers carry the version of `apps/desktop/package.json`, which is `0.0.0`.
- **The app's id**, `io.github.thomassidor.groovekeeper`. Windows keeps installed versions apart by it, so it should be settled before the first release and not changed after.
- **A system as old as the oldest to be supported, to build the Linux ones on.** They are built on Ubuntu 24.04, and the engine in them asks for a C library at least that new (glibc 2.39).
- Tagging and publishing a release is the owner's to do or to ask for.

## Not done

- No updates from inside the app.
- No Flatpak. SPEC asks for an AppImage and a Flatpak or a .deb.
- Nobody has installed one of the installers on a clean computer. CI starts the app from the folder the installers are made of, not from an installed copy.
- On Ubuntu 24.04 an AppImage of an Electron app may refuse to start until the system lets it make its sandbox. The .deb is the surer way there.
- Electron's switches for what a packaged app may be started with (its "fuses") are as they come.
