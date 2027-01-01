// The screens around the main window: welcome, first run, import, the check
// table, the import report, the brief, export and settings (SPEC sections 2, 5, 9 to 12).
import { lockupSvg } from '../brand/art.mjs';
import { button, check, choice, code, esc, field, icon, input, kv, lab, link, meter, num, progress, seg, sign, table, tabs, tag, tk, toggle, v } from './kit.mjs';
import { SONG } from './song.mjs';

const M = '\u2212';
const cx = (...n) => n.filter(Boolean).join(' ');
export const lockup = (h = 26) => lockupSvg({ height: h, line: v('text'), point: v('text') });

// ---------------------------------------------------------------- pieces used only on these screens

// Where the user is in the way from files to a running project.
export function steps(items, on) {
  return `<ol class="c-steps" aria-label="Steps">${items.map((name, i) => `<li class="${cx('c-step', i === on && 'is-on', i < on && 'is-done')}"${i === on ? ' aria-current="step"' : ''}>${num(String(i + 1))}${esc(name)}</li>`).join('')}</ol>`;
}

// A large thing to press, with a picture, a name and one sentence.
export function action(ic, title, text, { state = '' } = {}) {
  return `<div class="${cx('c-action', state && `is-${state}`)}" role="button">${icon(ic, 24)}<div><b>${esc(title)}</b><p>${esc(text)}</p></div>${icon('chevron-right', 16)}</div>`;
}

export const drop = (text, { state = '' } = {}) => `<div class="${cx('c-drop', state && `is-${state}`)}">${icon('import', 16)}<span>${esc(text)}</span></div>`;

// One step of work the app does itself (not the AI): done, doing, todo, problem or failed.
export function task(state, title, note = '', extra = '') {
  const art = {
    done: icon('check', 14),
    doing: `<svg class="c-task-doing" width="20" height="14" viewBox="0 0 20 14" aria-hidden="true"><rect x="0" y="5" width="4" height="4"/><rect x="6" y="5" width="4" height="4"/><rect class="gk-late" x="12" y="5" width="4" height="4"/></svg>`,
    todo: sign('todo'),
    problem: icon('triangle-alert', 14),
    failed: icon('octagon-alert', 14),
  }[state];
  return `<div class="${cx('c-task', `is-${state}`)}"><span class="c-task-sign">${art}</span><div><b>${esc(title)}</b>${note ? `<p>${note}</p>` : ''}${extra}</div></div>`;
}

export const note = (ic, html, { kind = '' } = {}) => `<div class="${cx('c-note', kind && `is-${kind}`)}">${icon(ic, 16)}<div>${html}</div></div>`;

const PRIVACY = 'Audio never leaves this computer. Only the brief, names, the project\u2019s structure and measurements go to the model, and pictures of a plugin\u2019s window, if you allow them in Settings.';
const privacy = () => note('lock', `<b>${PRIVACY.split('. ')[0]}.</b> ${PRIVACY.split('. ')[1]}`);

function page({ bar = '', body, foot = '', cls = '' }) {
  return `<div class="w-page ${cls}"><header class="w-bar">${lockup()}${bar}</header><main class="w-body">${body}</main>${foot ? `<footer class="w-foot">${foot}</footer>` : ''}</div>`;
}
const flow = (on) => steps(['Open', 'Check', 'Brief', 'Run'], on);
const signedIn = () => tag('Claude Code \u00b7 signed in', { kind: 'ok' });

// ---------------------------------------------------------------- 1. Welcome, and first run

const recent = () =>
  table(
    ['Project', 'From', 'Where it stands', 'Opened'],
    [
      [`<b>${SONG.name}</b>`, 'Ableton project', `${sign('waiting', 13)}Mix, waiting for you`, num('today 14:52')],
      ['<b>Paper Boats</b>', '23 audio files', `${icon('check', 13)}Finished, exported`, num('21 Dec')],
      ['<b>Low Tide (demo 3)</b>', 'Ableton project', `${sign('todo', 13)}Arrange, not started`, num('17 Dec')],
    ],
    { cols: 'minmax(0,1.3fr) minmax(0,1fr) minmax(0,1.4fr) 96px' },
  );

const openColumn = () => `<section class="w-col">
  <h1 class="w-h1">Start a song</h1>
  <p class="w-lead">Bring an Ableton project or your recordings. You say what the song should become; the AI prepares, arranges, mixes and masters it, and shows every step.</p>
  <div class="w-stack">
    ${action('folder-open', 'Open an Ableton project', 'Pick the project folder. Nothing in it is changed: what is needed is copied.')}
    ${action('file-audio', 'Start from audio files', 'WAV, AIFF, FLAC, MP3 or Ogg. Folders and file names become parts and variants.')}
    ${drop('Or drop a folder or files anywhere in this window')}
  </div>
</section>`;

export const welcome = () =>
  page({
    cls: 'is-welcome',
    bar: `<span class="w-sp"></span>${signedIn()}${button('', { ic: 'settings', title: 'Settings' })}`,
    body: `${openColumn()}<section class="w-col"><h2 class="w-h2">Recent</h2>${recent()}<span class="w-sp"></span>${privacy()}</section>`,
    foot: `${lab('Groovekeeper 0.1 \u00b7 AGPL-3.0')}<span class="w-sp"></span>${link('What the AI can and cannot do')}`,
  });

export const firstRun = () =>
  page({
    cls: 'is-welcome',
    bar: `<span class="w-sp"></span>${tag('Claude Code \u00b7 not signed in', { kind: 'warn' })}${button('', { ic: 'settings', title: 'Settings' })}`,
    body: `${openColumn()}<section class="w-col">
      <h2 class="w-h2">Before the AI can work</h2>
      <p class="mut">Groovekeeper works through Claude Code, with your own Claude plan. You sign in there, not here: Groovekeeper never sees your password.</p>
      <div class="w-tasks">
        ${task('done', 'Claude Code is installed', num('C:\\Users\\mira\\.local\\bin\\claude.exe \u00b7 2.4.1'))}
        ${task('problem', 'Nobody is signed in', 'Open a terminal, run this, and follow what it says:', code('claude') + `<div class="w-row">${button('Check again', { ic: 'refresh-cw' })}${button('Claude Code is somewhere else', { kind: 'quiet' })}</div>`)}
        ${task('todo', 'Pick an audio output', 'Can wait. The default device is used until you choose.')}
      </div>
      ${note('info', 'An <b>ANTHROPIC_API_KEY</b> was found in this computer\u2019s environment. Groovekeeper ignores it, so the work counts against your plan and is not billed by use.')}
      <span class="w-sp"></span>
      <p class="mut small">You can open a project, listen and export without signing in. Only the four AI stages need it.</p>
    </section>`,
    foot: `${lab('Groovekeeper 0.1 \u00b7 AGPL-3.0')}<span class="w-sp"></span>${link('How to install Claude Code')}`,
  });

// ---------------------------------------------------------------- 2. Import, check table, import report

export const importing = () =>
  page({
    bar: `${flow(0)}<span class="w-sp"></span>${signedIn()}`,
    body: `<section class="w-col is-narrow">
      <h1 class="w-h1">Importing ${SONG.name}</h1>
      <p class="mut num small">D:\\Music\\Harbour Lights Project\\Harbour Lights.als</p>
      <div class="w-tasks">
        ${task('done', 'Read the Set', 'Live 12.1 \u00b7 15 tracks, 2 groups, 1 return, 8 locators')}
        ${task('doing', 'Copying the audio', '31 of 46 files \u00b7 1.2 of 1.9 GB', progress(13, 20))}
        ${task('problem', '2 tracks are MIDI', 'They need to become audio. Choose on the right.')}
        ${task('problem', '1 sample was not found', 'BV_double_03.wav')}
        ${task('todo', 'Find parts and variants')}
      </div>
      <span class="w-sp"></span>
      ${note('lock', 'The original project is only read. The audio is copied into a new project folder.')}
    </section>
    <section class="w-col">
      <h2 class="w-h2">2 tracks need to become audio</h2>
      <p class="mut">MIDI and Ableton\u2019s own instruments only play inside Live. In Live, use <b>Freeze</b> and then <b>Flatten</b> on each track, or export the tracks as audio files.</p>
      ${table(['Track in the Set', 'Why', 'Audio found'], [[`<b>Wurlitzer</b>`, 'MIDI \u00b7 instrument: Electric', tag('Wurlitzer.wav', { kind: 'ok' })], [`<b>Shaker</b>`, 'MIDI \u00b7 Drum Rack', tag('No file with this name', { kind: 'warn' })]], { cols: 'minmax(0,1fr) minmax(0,1.2fr) minmax(0,1.2fr)' })}
      <div class="w-stack" role="radiogroup">
        ${choice('Set plus stems', 'Pick a folder of tracks exported from Live. They are matched to the Set\u2019s tracks by name. Tempo, sections and structure still come from the Set.', { on: true, tag: 'Recommended' })}
        <div class="w-indent">${field('Folder of exported tracks', `<div class="w-row">${input('D:\\Music\\Harbour Lights Project\\Stems', { ic: 'folder-open', kind: 'num' })}${button('Browse')}</div>`, { help: 'Matched 1 of 2. Shaker will be left out unless a file named Shaker is added.' })}</div>
        ${choice('Continue without them', 'Wurlitzer and Shaker are left out. The import report will say so.')}
      </div>
      <h2 class="w-h2">1 sample was not found</h2>
      <div class="w-rowbox">${icon('file-audio', 16)}<div><b class="num">BV_double_03.wav</b><p class="mut small">Used by Backing vocals, bars 49 to 56. It is not in the project folder.</p></div><span class="w-sp"></span>${button('Pick a folder')}${button('Leave it out', { kind: 'quiet' })}</div>
    </section>`,
    foot: `${button('Cancel import')}<span class="w-sp"></span><span class="mut small">Copying goes on while you choose</span>${button('Continue', { kind: 'primary', ic: 'arrow-right' })}`,
  });

const role = (r, state = '') => input(r, { kind: 'select', state, placeholder: 'Choose a role' });
export const checkTable = () =>
  page({
    bar: `${flow(1)}<span class="w-sp"></span>${signedIn()}`,
    body: `<section class="w-col">
      <div class="w-headrow"><h1 class="w-h1">Check what was found</h1><span class="mut">Correct anything that is wrong. The AI works from this table.</span></div>
      ${table(
        ['Part', 'Role', 'Variants', 'From', 'Note'],
        [
          ['<i class="sw tk-02"></i><b>Kick</b>', role('Drums'), num('1'), 'Track, 6 clips', tag('Set: Drum kit', { ic: 'list-checks' })],
          ['<i class="sw tk-02"></i><b>Snare</b>', role('Drums'), num('1'), 'Track, 6 clips', tag('Set: Drum kit', { ic: 'list-checks' })],
          ['<i class="sw tk-02"></i><b>Overheads</b>', role('Drums'), num('1'), 'Track, 7 clips', tag('Set: Drum kit', { ic: 'list-checks' })],
          ['<i class="sw tk-05"></i><b>Bass</b>', role('Bass'), `${num('2')}<span class="mut">takes, take 1 used</span>`, 'Take lanes', ''],
          ['<i class="sw tk-08"></i><b>Guitar L</b>', role('Rhythm guitar'), num('1'), 'Track, 7 clips', ''],
          ['<i class="sw tk-08"></i><b>Guitar R</b>', role('Rhythm guitar'), num('1'), 'Track, 4 clips', ''],
          ['<i class="sw tk-06"></i><b>Lead guitar</b>', role('Lead guitar'), `${num('3')}<span class="mut">from Session View</span>`, 'Track and Session', ''],
          ['<i class="sw tk-10"></i><b>Wurlitzer</b>', role('Keys'), num('1'), 'Stem: Wurlitzer.wav', tag('From a stem')],
          ['<i class="sw tk-11"></i><b>Lead vocal</b>', role('Lead vocal'), `${num('4')}<span class="mut">takes, take 2 used</span>`, 'Take lanes', tag('Warped: slightly different', { kind: 'warn' })],
          ['<i class="sw tk-01"></i><b>Backing vocals</b>', role('Backing vocals'), num('1'), 'Track, 3 clips', tag('1 sample missing', { kind: 'warn' })],
          { state: 'selected', cells: ['<i class="sw tk-neutral"></i><b>Audio 14</b>', role('', 'error'), num('1'), 'Track, 1 clip', tag('Unclear name', { kind: 'warn' })] },
          { state: 'off', cells: ['<i class="sw tk-neutral"></i><b>Shaker</b>', 'Left out', num('0'), 'MIDI \u00b7 Drum Rack', tag('No audio given')] },
        ],
        { cols: 'minmax(0,1fr) 170px 170px minmax(0,1fr) 216px' },
      )}
    </section>
    <aside class="w-side">
      ${field('Tempo', input('104.00', { kind: 'num', unit: 'bpm' }), { help: 'From the Set. No tempo changes.' })}
      ${field('Time signature', input('4 / 4', { kind: 'num' }))}
      ${field('Key', input('A major', { kind: 'select' }), { help: 'Measured from bass and guitars. Change it if it is wrong.' })}
      ${field('Sections', `<div class="w-seclist">${['Intro 1', 'Verse 1 9', 'Chorus 1 25', 'Verse 2 33', 'Chorus 2 49', 'Bridge 57', 'Chorus 3 65', 'Outro 81'].map((s) => `<span>${s.replace(/ (\d+)$/, '')}${num(s.match(/(\d+)$/)[1])}</span>`).join('')}</div>`, { help: 'From 8 locators in the Set.' })}
    </aside>`,
    foot: `${button('Back', { ic: 'arrow-left' })}<span class="w-sp"></span>${tag('1 part needs a role', { kind: 'warn' })}${button('Continue to the brief', { state: 'disabled' })}`,
    cls: 'has-side',
  });

const repItem = (text, sub = '') => `<li><span>${text}</span>${sub ? `<p>${sub}</p>` : ''}</li>`;
export const report = () =>
  page({
    bar: `${flow(1)}<span class="w-sp"></span>${signedIn()}`,
    body: `<div class="w-headrow is-full"><h1 class="w-h1">Import report</h1><span class="mut">${SONG.name} \u00b7 Live 12.1 \u00b7 imported 28 Dec, 13:36 \u00b7 the original project was not changed</span></div>
    <section class="w-rep"><h2 class="w-h2">${icon('check', 18)}Carried over${num('7')}</h2><ul>
      ${repItem('14 tracks, 2 groups as buses, 1 return', 'Names and colours kept. Colours are matched to the nearest of the 12 track colours.')}
      ${repItem('Tempo 104 bpm, 4 / 4, no tempo changes')}
      ${repItem('8 locators as section boundaries')}
      ${repItem('46 audio clips', 'Position, trim, fades, gain and transpose.')}
      ${repItem('Volume, pan, sends and mutes', 'They are where the mix starts. The AI may change them.')}
      ${repItem('Volume automation on 3 tracks')}
      ${repItem('9 take lanes and 2 Session View clips, as variants')}
    </ul></section>
    <section class="w-rep is-warn"><h2 class="w-h2">${icon('triangle-alert', 18)}Changed${num('3')}</h2><ul>
      ${repItem('12 warped clips are stretched here', 'Lead vocal and Guitar R. They will sound slightly different from Live.')}
      ${repItem('Wurlitzer plays from the stem Wurlitzer.wav', 'It was a MIDI track with the instrument Electric.')}
      ${repItem('6 files resampled from 44.1 to 48 kHz')}
    </ul></section>
    <section class="w-rep is-off"><h2 class="w-h2">${icon('x', 18)}Left out${num('5')}</h2><ul>
      ${repItem('Shaker', 'MIDI with a Drum Rack, and no stem was given.')}
      ${repItem('BV_double_03.wav', 'Not found. Backing vocals has a gap in bars 49 to 56.')}
      ${repItem('3 third-party plugins: listed, not loaded', 'Tape Deck 2 on Guitars, Vintage Plate on Reverb, Tilt on Master.')}
      ${repItem('11 Ableton devices', 'EQ Eight \u00d7 5, Compressor \u00d7 3, Reverb, Glue Compressor, Utility. They only run inside Live.')}
      ${repItem('3 things the reader did not know', 'Skipped and counted. Details are in the saved report.')}
    </ul></section>`,
    foot: `${button('Save a copy', { ic: 'download' })}<span class="mut small">Kept in the project as import-report.md</span><span class="w-sp"></span>${button('Continue to the brief', { kind: 'primary', ic: 'arrow-right' })}`,
    cls: 'is-report',
  });

// ---------------------------------------------------------------- 3. Brief and mode

export const brief = () =>
  page({
    bar: `${flow(2)}<span class="w-sp"></span>${signedIn()}`,
    body: `<section class="w-col">
      <h1 class="w-h1">What should it become?</h1>
      ${field('Brief', input('Warm indie rock, about 3:30, vocals up front.', { kind: 'area', state: 'focus' }), { help: 'A sentence is enough. You can say more at any stage.' })}
      <h2 class="w-h2">How much do you want to decide?</h2>
      <div class="w-pair" role="radiogroup">
        ${choice('Staged', 'The AI stops after Prepare, Arrange, Mix and Master. You approve, say what to change, or go back.', { on: true, tag: 'Usual' })}
        ${choice('Just finish it', 'All four stages run without stopping. Each still leaves a checkpoint to return to.')}
      </div>
      <h2 class="w-h2">The arrangement in the Set</h2>
      <div class="w-trio" role="radiogroup">
        ${choice('Keep it', 'Sections and variants stay as they are. Only Prepare, Mix and Master run.', { on: true })}
        ${choice('Improve it', 'The AI may change sections and swap variants.')}
        ${choice('Build a new one', 'The AI chooses from everything that was recorded.')}
      </div>
      <div class="w-flair">${lab('Flair')}${seg(['None', 'A little', 'Plenty'], 'None', { state: 'disabled' })}<span class="c-help">Nothing is added while the arrangement is kept.</span></div>
    </section>
    <aside class="w-side">
      ${field('Master for', input(`Streaming \u00b7 ${M}14 LUFS, ${M}1 dBTP`, { kind: 'select' }))}
      <div class="w-pair">${field('Edits per stage', input('40', { kind: 'num' }))}${field('Turns per stage', input('80', { kind: 'num' }))}</div>
      ${field('Leave as is', `<div class="w-locks">${toggle('Lead guitar', { on: true })}${toggle('Lead vocal')}${toggle('Reverb')}</div>`, { help: 'The AI cannot change these tracks. You can switch any track later, in the timeline.' })}
      <span class="w-sp"></span>
      ${privacy()}
    </aside>`,
    foot: `${button('Back', { ic: 'arrow-left' })}<span class="w-sp"></span><span class="mut small">Uses your Claude plan. Turns and tokens are shown as it works.</span>${button('Start with Prepare', { kind: 'primary', ic: 'play' })}`,
    cls: 'has-side',
  });

// ---------------------------------------------------------------- 5. Export

export const exporting = () =>
  page({
    bar: `<span class="w-title">${SONG.name}</span>${lab('Export')}<span class="w-sp"></span>${button('', { ic: 'x', title: 'Close' })}`,
    body: `<section class="w-col">
      <h1 class="w-h1">Export</h1>
      <div class="w-form">
        ${field('What', `<div class="w-row">${check('Stereo master', { on: true })}${check('Stems', { on: true })}${seg(['Per track', 'Per bus'], 'Per bus')}</div>`)}
        ${field('Format', `<div class="w-row">${seg(['WAV', 'FLAC'], 'WAV')}${seg(['16 bit', '24 bit', '32 bit float'], '24 bit')}<span class="mut small">${SONG.rate}, the project\u2019s rate</span></div>`, { help: 'At 16 bit, dither is added.' })}
        ${field('Folder', `<div class="w-row">${input('D:\\Music\\Harbour Lights Project\\Groovekeeper export', { ic: 'folder-open', kind: 'num' })}${button('Browse')}</div>`)}
      </div>
      <h2 class="w-h2">6 files</h2>
      ${table(
        ['File', 'Holds', 'Length', 'Size'],
        [
          ['<b class="num">Harbour Lights - master.wav</b>', 'The finished master', num('3:32'), num('61 MB')],
          ['<span class="num">Harbour Lights - Drums.wav</span>', 'Kick, Snare, Overheads', num('3:32'), num('61 MB')],
          ['<span class="num">Harbour Lights - Bass.wav</span>', 'Bass', num('3:32'), num('61 MB')],
          ['<span class="num">Harbour Lights - Guitars.wav</span>', 'Guitar L, Guitar R, Lead guitar', num('3:32'), num('61 MB')],
          ['<span class="num">Harbour Lights - Keys.wav</span>', 'Wurlitzer', num('3:32'), num('61 MB')],
          ['<span class="num">Harbour Lights - Vocals.wav</span>', 'Lead vocal, Backing vocals', num('3:32'), num('61 MB')],
        ],
        { cols: 'minmax(0,1.5fr) minmax(0,1.2fr) 70px 70px' },
      )}
    </section>
    <aside class="w-side">
      <h2 class="w-h2">The master, measured</h2>
      ${kv('Integrated', `${M}14.0 LUFS`)}${meter(0.78, { w: 232, h: 8, target: 0.78 })}
      ${kv('Target', `${M}14.0 LUFS`)}${kv('True peak', `${M}1.0 dBTP`)}${kv('Loudness range', '6.2 LU')}
      <div class="w-row">${tag('On target', { kind: 'ok' })}${tag('No clipping', { kind: 'ok' })}</div>
      <span class="w-sp"></span>
      ${note('info', 'Stems are all 3:32 long and start at bar 1, so they line up when you bring them back into Ableton. Reverb is printed into each stem.')}
      ${note('headphones', 'Solo and mute are for listening. They are not part of the export.')}
    </aside>`,
    foot: `${button('Cancel')}<span class="w-sp"></span><span class="mut small">366 MB \u00b7 about 40 seconds</span>${button('Export 6 files', { kind: 'primary', ic: 'download' })}`,
    cls: 'has-side',
  });

// ---------------------------------------------------------------- 6. Settings

export const settings = () =>
  page({
    bar: `<span class="w-title">Settings</span><span class="w-sp"></span>${button('', { ic: 'x', title: 'Close' })}`,
    body: `<nav class="w-nav">${tabs([['Claude', 'terminal', tag('Signed in', { kind: 'ok' })], ['Audio', 'volume-2', ''], ['Plugins', 'plug', tag('1 blocked', { kind: 'warn' })], ['MCP', 'cpu', tag('On')]], 'Claude')}</nav>
    <section class="w-col">
      <div class="w-set"><h2 class="w-h2">Claude</h2>
        ${field('The AI runs on', input('Claude Code, with your plan', { kind: 'select' }), { help: 'Claude API with a key comes later.' })}
        ${kv('Signed in as', 'mira@example.com')}${kv('Plan', 'Max')}
        ${field('The claude command', `<div class="w-row">${input('C:\\Users\\mira\\.local\\bin\\claude.exe', { kind: 'num' })}${button('Change')}</div>`, { help: 'Found by itself. Version 2.4.1.' })}
        <div class="w-pair">${field('Edits per stage', input('40', { kind: 'num' }))}${field('Turns per stage', input('80', { kind: 'num' }))}</div>
        <p class="mut small">To sign in or out, use Claude Code in a terminal. Groovekeeper has no sign-in of its own and never sees your password.</p>
      </div>
      <div class="w-set"><h2 class="w-h2">Audio</h2>
        <div class="w-pair">${field('Driver', input('WASAPI', { kind: 'select' }))}${field('Output', input('Speakers (Scarlett 2i2)', { kind: 'select' }))}</div>
        <div class="w-pair">${field('Sample rate', input('48 kHz', { kind: 'select' }))}${field('Buffer', input('256 samples', { kind: 'select' }), { help: '5.3 ms' })}</div>
        <div class="w-row">${button('Play test tone', { ic: 'volume-2' })}${meter(0.42, { w: 120, target: 0.86 })}</div>
      </div>
    </section>
    <section class="w-col">
      <div class="w-set"><h2 class="w-h2">Plugins</h2>
        ${table(
          ['VST3 effect', 'State', 'The AI may use it'],
          [
            ['<span class="w-two"><b>Vintage Plate</b><span class="mut small">Greyfield</span></span>', tag('Ready', { kind: 'ok' }), `${toggle('', { on: true, title: 'The AI may use Vintage Plate' })}<span class="mut small">9 of 31 settings</span>`],
            ['<span class="w-two"><b>Tilt</b><span class="mut small">Greyfield</span></span>', tag('Ready', { kind: 'ok' }), `${toggle('', { state: 'disabled', title: 'The AI may use Tilt' })}${button('Make a profile', { small: true })}`],
            ['<span class="w-two"><b>Tape Deck 2</b><span class="mut small">Northfield Audio</span></span>', tag('Blocked: crashed', { kind: 'danger' }), button('Try again', { small: true, ic: 'refresh-cw' })],
            { state: 'off', cells: ['<span class="w-two"><b>Wide Boy</b><span class="mut small">Northfield Audio</span></span>', tag('Not installed', { kind: 'warn' }), '<span class="mut small">Its settings are kept</span>'] },
          ],
          { cols: 'minmax(0,1fr) 170px minmax(0,1.15fr)' },
        )}
        <div class="w-row">${button('Scan again', { ic: 'search' })}<span class="mut small">2 folders \u00b7 scanned today 13:20 \u00b7 each plugin is tested separately first</span></div>
      </div>
      <div class="w-set"><h2 class="w-h2">MCP server</h2>
        <div class="w-row">${toggle('Let other programs drive Groovekeeper', { on: true })}<span class="w-sp"></span>${tag('Claude Code connected', { kind: 'ok' })}</div>
        <p class="mut small">Only programs on this computer, and only with the token. Same tools, undo and locks as the built-in AI. While the built-in AI is working, others have to wait.</p>
        ${field('Paste this in a terminal to add it to Claude Code', code('claude mcp add --transport http groovekeeper http://127.0.0.1:47821/mcp --header "Authorization: Bearer gk_\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u20227f3a"'))}
        <div class="w-row">${button('Make a new token', { kind: 'danger' })}<span class="mut small">The old token stops working at once.</span></div>
      </div>
    </section>`,
    cls: 'is-settings',
  });

export const screensCss = tk(`
.w-page{width:100%;height:100%;display:flex;flex-direction:column;background:$bg;overflow:hidden}
.w-bar{height:var(--top);flex:none;display:flex;align-items:center;gap:$sp5;padding:0 $sp5;background:$panel;border-bottom:$thin solid $line}
.w-title{font-size:$s-title;font-weight:$w-strong}
.w-sp{flex:1}
.w-body{flex:1;min-height:0;width:100%;max-width:1440px;margin:0 auto;padding:$sp7;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:$sp7;align-content:start}
.is-wide .w-body{padding:$sp8;gap:$sp8}
.has-side .w-body{grid-template-columns:minmax(0,1fr) 300px}
.is-wide .has-side .w-body{grid-template-columns:minmax(0,1fr) 360px}
.is-report .w-body{grid-template-columns:repeat(3,minmax(0,1fr));gap:$sp6}
.is-settings .w-body{grid-template-columns:200px minmax(0,1fr) minmax(0,1.15fr);gap:$sp6;padding-top:$sp6}
.w-foot{flex:none;display:flex;align-items:center;gap:$sp4;padding:$sp4 $sp7;border-top:$thin solid $line;background:$panel}
.w-col,.w-side{display:flex;flex-direction:column;gap:$sp5;min-width:0;min-height:0}
.w-col.is-narrow{max-width:460px}
.w-body:has(.is-narrow){grid-template-columns:minmax(0,0.75fr) minmax(0,1.25fr)}
.w-side{padding-left:$sp6;border-left:$thin solid $line;gap:$sp4;height:100%}
.w-h1{font-size:$s-screen;font-weight:$w-strong;letter-spacing:$t-title;line-height:$l-tight}
.w-h2{font-size:$s-head;font-weight:$w-strong;letter-spacing:$t-title;line-height:$l-tight;display:flex;align-items:center;gap:$sp3}
.w-h2 .num{font-size:$s-small;color:$muted;font-weight:$w-regular;margin-left:auto}
.w-lead{font-size:$s-title;line-height:$l-text;color:$muted;max-width:46ch}
.w-headrow{display:flex;align-items:baseline;gap:$sp5;flex-wrap:wrap}
.w-headrow.is-full{grid-column:1/-1}
.w-stack{display:flex;flex-direction:column;gap:$sp3}
.w-tasks{display:flex;flex-direction:column;gap:$sp4}
.w-row{display:flex;align-items:center;gap:$sp3;min-width:0}
.w-row>.c-in{flex:1}
.w-pair{display:grid;grid-template-columns:1fr 1fr;gap:$sp3}
.w-trio{display:grid;grid-template-columns:1fr 1fr 1fr;gap:$sp3}
.w-flair{display:flex;align-items:center;gap:$sp4}
.w-indent{padding-left:$sp6}
.w-form{display:flex;flex-direction:column;gap:$sp5}
.w-rowbox{display:flex;align-items:center;gap:$sp4;padding:$sp4;border:$thin solid $line;background:$panel}
.w-locks{display:flex;flex-direction:column;gap:$sp3;padding:$sp2 0}
.w-two{display:flex;flex-direction:column;line-height:1.25;padding:5px 0;min-width:0}
.w-seclist{display:grid;grid-template-columns:1fr 1fr;gap:1px $sp5;font-size:$s-small}
.w-seclist span{display:flex;justify-content:space-between}
.w-seclist .num{color:$muted}
.w-nav{border-right:$thin solid $line;height:100%}
.w-set{display:flex;flex-direction:column;gap:$sp4;padding-bottom:$sp5;border-bottom:$thin solid $line}
.w-set:last-child{border-bottom:0}
.w-rep{display:flex;flex-direction:column;gap:$sp4;padding:$sp5;background:$panel;border:$thin solid $line;align-self:start}
.w-rep>h2>.ic{color:$ok}
.w-rep.is-warn>h2>.ic{color:$warn}
.w-rep.is-off>h2>.ic{color:$muted}
.w-rep ul{display:flex;flex-direction:column}
.w-rep li{padding:$sp3 0;border-top:$thin solid $faint}
.w-rep li p{font-size:$s-small;color:$muted}
.is-welcome .w-body{align-content:stretch}
.is-welcome .w-col{padding-top:$sp6}

.c-steps{display:flex;align-items:center;gap:$sp5;margin-left:$sp6}
.c-step{display:flex;align-items:center;gap:$sp3;font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;color:$muted;white-space:nowrap}
.c-step .num{width:18px;height:18px;display:grid;place-items:center;border:$thin solid $line}
.c-step.is-on{color:$text;font-weight:$w-bold}
.c-step.is-on .num{background:$accent;border-color:$accent;color:$bg}
.c-step.is-done .num{border-color:$outline;color:$text}
.c-action{display:flex;align-items:center;gap:$sp5;padding:$sp5;border:$thin solid $outline}
.c-action>div{flex:1;min-width:0}
.c-action b{font-size:$s-title}
.c-action p{color:$muted}
.c-action>svg:first-child{color:$accent}
.c-action.is-hover{background:$raised;border-color:$accent}
.c-action.is-focus,.c-drop.is-focus{outline:$thick solid $focus;outline-offset:2px}
.c-drop{display:flex;align-items:center;gap:$sp3;padding:$sp4 $sp5;color:$muted;border:$thin solid $line}
.c-drop.is-over{border-color:$text;color:$text;background:$raised}
.c-task{display:grid;grid-template-columns:20px minmax(0,1fr);gap:$sp3;align-items:start}
.c-task-sign{height:18px;display:flex;align-items:center}
.c-task>div{display:flex;flex-direction:column;gap:$sp2;min-width:0}
.c-task p{font-size:$s-small;color:$muted}
.c-task-doing{fill:$text}
.c-task.is-done>.c-task-sign{color:$ok}
.c-task.is-problem>.c-task-sign{color:$warn}
.c-task.is-failed>.c-task-sign{color:$danger}
.c-task.is-todo b{color:$muted;font-weight:$w-regular}
.c-note{display:flex;gap:$sp4;padding:$sp4;border:$thin solid $line;font-size:$s-small;color:$muted}
.c-note>.ic{color:$text;margin-top:1px}
.c-note b{color:$text}
`);
