// Puts the app together as it is installed.
//
//   node scripts/package.mjs               the app as a folder, ready to run: apps/desktop/dist/installers/<system>-unpacked
//   node scripts/package.mjs --installers  the installers too: on Windows a setup program, on Linux an AppImage and a .deb
//   --plain                                leaves the program file as Electron made it (on Windows: without the app's
//                                          icon). Then nothing is fetched to make the folder.
//
// It needs the engine built (engine/CMakeLists.txt) and makes for the system it runs on. Nothing is signed: that
// needs certificates (docs/release.md).
//
// What is in the app's folder:
//
//   package.json                 the name, the version, and where the main process starts
//   agent/src/main.js            the main process as one file, with what it uses of packages/ and node_modules
//   agent/prompts/               the stage prompts, which the agent reads when it starts
//   protocol/schema/protocol.json  the commands, which the agent reads when it starts
//   preload.cjs                  what the window's page is given of the main process
//   window/                      the window's page
//   LICENSE, THIRD_PARTY.md
//
// The main process sits at agent/src because packages/agent reads its prompts and the schema from beside its own
// sources (../prompts and ../../protocol/schema). As one file in the same place of a folder laid out the same way,
// it finds them without knowing that it was built.
//
// The engine program goes beside the app, into the program's resources, where it can be started.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'apps', 'desktop');
const stage = join(desktop, 'dist', 'app');
const output = join(desktop, 'dist', 'installers');
const installers = process.argv.includes('--installers');
const plain = process.argv.includes('--plain');
const require = createRequire(import.meta.url);

const windows = process.platform === 'win32';
const engineName = windows ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
const engine = [process.env.GK_ENGINE, join(root, 'engine', 'build', 'Release', engineName), join(root, 'engine', 'build', engineName)].find((place) => place && existsSync(place));
if (!engine) throw new Error('The engine program was not found. Build it first: see engine/CMakeLists.txt.');
if (process.platform !== 'win32' && process.platform !== 'linux') throw new Error(`Installers are made for Windows and Linux. This is ${process.platform}.`);

const own = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const electronVersion = require('electron/package.json').version;

// 1. The window's page
await build({ configFile: join(desktop, 'vite.config.ts') });

// 2. The main process, as one file. Everything it imports goes into it but Electron itself and Node's own modules.
rmSync(stage, { recursive: true, force: true });
await build({
  configFile: false,
  root: desktop,
  logLevel: 'warn',
  define: { __GK_BUNDLED__: 'true' },
  ssr: { noExternal: true, external: ['electron'] },
  build: {
    ssr: join(desktop, 'src', 'main.ts'),
    outDir: join(stage, 'agent', 'src'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rolldownOptions: { output: { format: 'es', entryFileNames: 'main.js', codeSplitting: false } },
  },
});

// 3. What it reads beside itself, and what goes out with it
cpSync(join(root, 'packages', 'agent', 'prompts'), join(stage, 'agent', 'prompts'), { recursive: true });
mkdirSync(join(stage, 'protocol', 'schema'), { recursive: true });
cpSync(join(root, 'packages', 'protocol', 'schema', 'protocol.json'), join(stage, 'protocol', 'schema', 'protocol.json'));
cpSync(join(desktop, 'src', 'window', 'preload.cjs'), join(stage, 'preload.cjs'));
cpSync(join(desktop, 'dist', 'window'), join(stage, 'window'), { recursive: true });
for (const file of ['LICENSE', 'THIRD_PARTY.md']) cpSync(join(root, file), join(stage, file));

// 4. Its own package.json. No dependencies: they are in main.js.
const maintainer = 'Groovekeeper <thomassidor@users.noreply.github.com>';
writeFileSync(
  join(stage, 'package.json'),
  `${JSON.stringify(
    {
      name: 'groovekeeper',
      productName: 'Groovekeeper',
      version: own.version,
      description: 'An AI-first DAW: it arranges, mixes and masters a song with you, and shows every step.',
      homepage: 'https://github.com/thomassidor/groovekeeper',
      author: maintainer,
      license: 'AGPL-3.0-only',
      type: 'module',
      main: 'agent/src/main.js',
    },
    null,
    2,
  )}\n`,
);

// 5. Electron around it, with the engine beside it
const { Arch, Platform, build: pack } = await import('electron-builder');
const icons = join(root, 'assets', 'brand', 'app-icon');
const platform = windows ? Platform.WINDOWS : Platform.LINUX;
const made = await pack({
  targets: installers ? platform.createTarget(windows ? ['nsis'] : ['AppImage', 'deb'], Arch.x64) : platform.createTarget('dir', Arch.x64),
  publish: 'never',
  config: {
    appId: 'io.github.thomassidor.groovekeeper',
    productName: 'Groovekeeper',
    copyright: 'Groovekeeper is free software under the GNU Affero General Public License, version 3.',
    directories: { app: stage, output },
    // The same Electron the tests run, as npm installed it: nothing is fetched
    electronDist: join(root, 'node_modules', 'electron', 'dist'),
    electronVersion,
    asar: true,
    files: ['**/*'],
    extraResources: [{ from: engine, to: `engine/${engineName}` }],
    npmRebuild: false,
    nodeGypRebuild: false,
    // Electron comes with a small app of its own, shown when it is started without one. It is never that here.
    afterPack: ({ appOutDir }) => rmSync(join(appOutDir, 'resources', 'default_app.asar'), { force: true }),
    // The words in ${} are the tool's own, filled in by it
    artifactName: 'Groovekeeper-${version}-${os}-${arch}.${ext}',
    // A project's file (the app leaves one in every project's folder) is opened with the app: a double-click on it
    // starts the app on that project. The installer tells the system so.
    fileAssociations: [{ ext: 'groovekeeper', name: 'Groovekeeper project', description: 'Groovekeeper project', role: 'Editor', mimeType: 'application/x-groovekeeper-project', ...(windows ? { icon: join(icons, 'groovekeeper.ico') } : {}) }],
    win: { icon: join(icons, 'groovekeeper.ico'), signAndEditExecutable: !plain },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true, license: join(root, 'LICENSE') },
    linux: {
      icon: join(icons, 'png', 'groovekeeper-512.png'),
      executableName: 'groovekeeper',
      category: 'AudioVideo',
      synopsis: 'An AI-first DAW',
      maintainer,
    },
    // What a .deb asks of the system. Naming any replaces the tool's own list of what Electron needs, so that list
    // is here as the tool has it (app-builder-lib 26.18.0, FpmTarget), and after it what the engine needs: sound,
    // and the two libraries JUCE draws text with. `ldd` on the engine, printed below, is where the last three are from.
    deb: {
      depends: [
        'libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0',
        'libasound2 | libasound2t64', 'libfreetype6', 'libfontconfig1',
      ],
    },
  },
});

const unpacked = join(output, windows ? 'win-unpacked' : 'linux-unpacked', windows ? 'Groovekeeper.exe' : 'groovekeeper');
console.log(`The app as a folder: ${dirname(unpacked)}`);
console.log(`Its program: ${unpacked}`);
for (const file of made) console.log(`Made: ${file}`);

// What the engine asks of the system it runs on, for the record of a build
if (!windows) {
  try {
    console.log(`The engine needs these of the system:\n${execFileSync('ldd', [engine], { encoding: 'utf8' })}`);
  } catch {
    // Without ldd there is nothing to say
  }
}
