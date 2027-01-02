// For a copy of the app that runs from this folder (not one that was installed): a shortcut on the desktop that
// starts it, and the system told that a project's file (.groovekeeper) is opened with it, so that a double-click
// on one opens that project. An installed copy needs none of this: its installer does both.
//
//   node scripts/register-windows.mjs            makes the shortcut and the association
//   node scripts/register-windows.mjs --remove   takes both away again
//
// Everything is for the user who runs it, and nothing needs an administrator: the shortcut is a file on their
// desktop, and the association is under HKEY_CURRENT_USER\Software\Classes.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.error('This is for Windows. On other systems the packaged app brings its own association.');
  process.exit(1);
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const app = join(root, 'apps', 'desktop');
const icon = join(root, 'assets', 'brand', 'app-icon', 'groovekeeper.ico');
const remove = process.argv.includes('--remove');
const ending = '.groovekeeper';
const kind = 'Groovekeeper.Project';
const classes = 'HKCU\\Software\\Classes';

const reg = (...args) => execFileSync('reg.exe', args, { stdio: ['ignore', 'ignore', 'pipe'] });
// The paths go to PowerShell in the environment, not in the command: a folder's name may hold any sign
const powershell = (script, env = {}) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, ...env }, encoding: 'utf8' }).trim();

const shortcut = powershell("Join-Path ([Environment]::GetFolderPath('Desktop')) 'Groovekeeper.lnk'");

if (remove) {
  for (const key of [`${classes}\\${ending}`, `${classes}\\${kind}`]) {
    try {
      reg('delete', key, '/f');
    } catch {
      // It was not there
    }
  }
  powershell('if (Test-Path -LiteralPath $env:GK_LNK) { Remove-Item -LiteralPath $env:GK_LNK }', { GK_LNK: shortcut });
  console.log(`Taken away: the shortcut ${shortcut}, and the association of ${ending} files.`);
} else {
  for (const [what, path] of [['Electron', electron], ['The app', app], ['The icon', icon]]) {
    if (!existsSync(path)) {
      console.error(`${what} is not at ${path}. Run "npm install" and "npm run build:app" in ${root} first.`);
      process.exit(1);
    }
  }
  reg('add', `${classes}\\${ending}`, '/ve', '/d', kind, '/f');
  reg('add', `${classes}\\${kind}`, '/ve', '/d', 'Groovekeeper project', '/f');
  reg('add', `${classes}\\${kind}\\DefaultIcon`, '/ve', '/d', `${icon},0`, '/f');
  reg('add', `${classes}\\${kind}\\shell\\open\\command`, '/ve', '/d', `"${electron}" "${app}" "%1"`, '/f');
  powershell(
    [
      '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:GK_LNK)',
      '$s.TargetPath = $env:GK_EXE',
      '$s.Arguments = \'"\' + $env:GK_APP + \'"\'',
      '$s.WorkingDirectory = $env:GK_ROOT',
      '$s.IconLocation = $env:GK_ICO + ",0"',
      "$s.Description = 'Groovekeeper'",
      '$s.Save()',
    ].join('; '),
    { GK_LNK: shortcut, GK_EXE: electron, GK_APP: app, GK_ROOT: root, GK_ICO: icon },
  );
  console.log(`Made: the shortcut ${shortcut}.`);
  console.log(`A double-click on a project's ${ending} file now opens it in the app that runs from ${root}.`);
}

// The file manager is told that what opens a kind of file has changed: it shows the icon without a new sign-in
try {
  powershell(
    "Add-Type -Namespace Gk -Name Shell -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int eventId, int flags, IntPtr a, IntPtr b);'; [Gk.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)",
  );
} catch {
  // The icon shows after the next sign-in then
}
