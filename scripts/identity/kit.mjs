// The components of the design system, as functions that return HTML. The
// component gallery and every mock-up are built from these same functions, so
// a mock-up cannot show something the system does not have.
//
// Naming: a component's class starts with "c-", a state with "is-".
// scripts/check-identity.mjs reads those classes to compare mock-ups and gallery.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssName, list } from '../../packages/design/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ICONS = join(here, '../../packages/design/icons');

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export const f = (n) => Number(n.toFixed(1));
const cx = (...names) => names.flat().filter(Boolean).join(' ');
const states = (list_) => (list_ ? String(list_).split(' ').filter(Boolean).map((s) => `is-${s}`) : []);

// ---------------------------------------------------------------- tokens in CSS
//
// CSS in this folder is written with short names, "$text" or "$s-body", and
// turned into the real variables here. An unknown name stops the build.
const SHORT = {
  bg: 'color.ground.base', panel: 'color.ground.panel', raised: 'color.ground.raised', sunken: 'color.ground.sunken',
  text: 'color.text.primary', muted: 'color.text.muted', onsignal: 'color.text.onSignal', onlight: 'color.text.onLight',
  line: 'color.line.divider', faint: 'color.line.faint', outline: 'color.line.outline', focus: 'color.line.focus',
  signal: 'color.signal.default', accent: 'color.accent.default', ok: 'color.status.ok', warn: 'color.status.warn', danger: 'color.status.danger',
  'm-level': 'color.audio.meterLevel', 'm-hot': 'color.audio.meterHot', 'm-clip': 'color.audio.meterClip', 'm-mark': 'color.audio.meterMark',
  before: 'color.audio.before', after: 'color.audio.after', auto: 'color.audio.automation', playhead: 'color.audio.playhead',
  'f-text': 'font.family.text', 'f-data': 'font.family.data',
  's-label': 'font.size.label', 's-small': 'font.size.small', 's-body': 'font.size.body', 's-title': 'font.size.title', 's-head': 'font.size.head', 's-screen': 'font.size.screen', 's-display': 'font.size.display',
  'w-regular': 'font.weight.regular', 'w-medium': 'font.weight.medium', 'w-strong': 'font.weight.strong', 'w-bold': 'font.weight.bold',
  'l-tight': 'font.line.tight', 'l-text': 'font.line.text', 't-label': 'font.tracking.label', 't-title': 'font.tracking.title',
  sp1: 'space.1', sp2: 'space.2', sp3: 'space.3', sp4: 'space.4', sp5: 'space.5', sp6: 'space.6', sp7: 'space.7', sp8: 'space.8',
  thin: 'border.thin', thick: 'border.thick', 'z-control': 'size.control', 'z-small': 'size.controlSmall', 'z-icon': 'size.icon', 'z-sign': 'size.sign', 'z-bracket': 'size.bracket', 'z-hit': 'size.hit',
  'o-bus': 'opacity.busWave', 'o-measure': 'opacity.measure', 'o-energy': 'opacity.energy', 'o-band': 'opacity.band', 'o-live': 'opacity.live', 'o-scrim': 'opacity.scrim',
  'd-fast': 'motion.duration.fast', 'd-base': 'motion.duration.base', 'd-slow': 'motion.duration.slow', 'd-pulse': 'motion.duration.pulse',
  ease: 'motion.easing.standard', 'ease-step': 'motion.easing.step',
};
const known = new Set(list.map((t) => t.path));
export function v(short) {
  const path = SHORT[short] ?? short;
  if (!known.has(path)) throw new Error(`No token for "${short}"`);
  return `var(${cssName(path)})`;
}
export const tk = (css) => css.replace(/\$([a-z][a-z0-9-]*(?:\.[a-zA-Z0-9]+)*)/g, (_, name) => v(name));

// ---------------------------------------------------------------- icons and signs

export const usedIcons = new Set();
const iconCache = new Map();

// A Lucide icon, drawn the Offbeat way: flat line ends, mitred joins, square rectangles.
// What is inside an icon's <svg>, with the rounded corners taken off its rectangles.
export function iconInner(name) {
  if (!iconCache.has(name)) {
    const raw = readFileSync(join(ICONS, 'lucide', `${name}.svg`), 'utf8');
    const inner = raw.slice(raw.indexOf('>', raw.indexOf('<svg')) + 1, raw.lastIndexOf('</svg>')).replace(/\s+/g, ' ').replace(/ r[xy]="[^"]*"/g, '').replace(/> </g, '><').trim();
    iconCache.set(name, inner);
  }
  return iconCache.get(name);
}

export function icon(name, size = 16, cls = '') {
  usedIcons.add(name);
  iconInner(name);
  return `<svg class="${cx('ic', cls)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true">${iconCache.get(name)}</svg>`;
}

export const STATES = {
  now: 'Changing now',
  changed: 'Changed',
  waiting: 'Waiting for approval',
  kept: 'Kept',
  reverted: 'Reverted',
  paused: 'Paused',
  failed: 'Failed',
  todo: 'To come',
};
const signCache = new Map();

// One of the AI state signs. Always shown with its word, or with the word as a tooltip.
export function signInner(state) {
  if (!STATES[state]) throw new Error(`No sign for "${state}"`);
  if (!signCache.has(state)) {
    const raw = readFileSync(join(ICONS, 'groovekeeper', `state-${state}.svg`), 'utf8');
    signCache.set(state, byClass(raw.slice(raw.indexOf('>') + 1, raw.lastIndexOf('</svg>')).trim()));
  }
  return signCache.get(state);
}

// A sign's file carries its two colours that are not the text colour as a style on the shape, so that the file
// is right by itself. On a page, a style written on an element is one the app's own rules refuse (its
// Content-Security-Policy lets styles come from its style sheets only), so here each becomes a class, and the
// colour comes from signCss below.
const signColours = new Map();
function byClass(inner) {
  const out = inner.replace(/<([a-z]+)((?:\s+[a-z-]+="[^"]*")*?)\s+style="(stroke|fill):var\(--gk-color-([a-z-]+),#[0-9A-Fa-f]{6}\)"/g, (_, tag, before, property, colour) => {
    const name = `sg-${property}-${colour}`;
    signColours.set(name, `${property}:var(--gk-color-${colour})`);
    const had = /\sclass="([^"]*)"/.exec(before);
    return had ? `<${tag}${before.replace(had[0], ` class="${had[1]} ${name}"`)}` : `<${tag} class="${name}"${before}`;
  });
  if (out.includes('style=')) throw new Error(`A sign has a style this does not know: ${out}`);
  return out;
}

export function sign(state, size = 14) {
  signInner(state);
  return `<svg class="sg sg-${state}" width="${size}" height="${size}" viewBox="0 0 14 14" fill="none" aria-hidden="true">${signCache.get(state)}</svg>`;
}

// ---------------------------------------------------------------- small pieces

export const lab = (text, cls = '') => `<span class="${cx('lab', cls)}">${esc(text)}</span>`;
export const num = (text, cls = '') => `<span class="${cx('num', cls)}">${esc(text)}</span>`;

export function button(label, { kind = '', state = '', ic = '', small = false, title = '' } = {}) {
  const off = String(state).includes('disabled');
  const iconOnly = !label;
  return `<span class="${cx('c-btn', states(kind), states(state), small && 'is-small', iconOnly && 'is-icon')}" role="button"${off ? ' aria-disabled="true"' : ''}${title ? ` aria-label="${esc(title)}" title="${esc(title)}"` : ''}>${ic ? icon(ic, small ? 12 : 14) : ''}${label ? esc(label) : ''}</span>`;
}

export const link = (label) => `<span class="c-link" role="link">${esc(label)}</span>`;

export function toggle(label, { on = false, state = '', title = '' } = {}) {
  return `<span class="${cx('c-sw', on && 'is-on', states(state))}" role="switch" aria-checked="${on}"${title ? ` aria-label="${esc(title)}"` : ''}><i></i>${label ? `<span>${esc(label)}</span>` : ''}</span>`;
}

export function input(value, { state = '', kind = '', placeholder = '', ic = '', unit = '', width = '' } = {}) {
  const empty = !value;
  const select = kind === 'select';
  return `<span class="${cx('c-in', states(kind), empty && 'is-empty', states(state))}" role="${select ? 'combobox' : 'textbox'}"${width ? ` style="width:${width}"` : ''}>${ic ? icon(ic, 14) : ''}<span class="c-in-v">${esc(value || placeholder)}</span>${unit ? `<span class="lab">${esc(unit)}</span>` : ''}${select ? icon('chevron-down', 14) : ''}</span>`;
}

export function field(label, control, { help = '', error = '' } = {}) {
  return `<div class="c-field">${lab(label)}${control}${error ? `<span class="c-help is-error">${icon('octagon-alert', 12)}${esc(error)}</span>` : help ? `<span class="c-help">${esc(help)}</span>` : ''}</div>`;
}

export function choice(title, text, { on = false, state = '', tag: t = '' } = {}) {
  return `<div class="${cx('c-choice', on && 'is-on', states(state))}" role="radio" aria-checked="${on}"><i class="dot"></i><div><div class="c-choice-t">${esc(title)}${t ? tag(t) : ''}</div><p>${esc(text)}</p></div></div>`;
}

export function check(label, { on = false, state = '' } = {}) {
  return `<span class="${cx('c-check', on && 'is-on', states(state))}" role="checkbox" aria-checked="${on}"><i>${on ? icon('check', 10) : ''}</i>${esc(label)}</span>`;
}

export function seg(items, on, { state = '' } = {}) {
  return `<span class="${cx('c-seg', states(state))}" role="radiogroup">${items.map((it) => `<span class="${cx('c-seg-item', it === on && 'is-on')}" role="radio" aria-checked="${it === on}">${esc(it)}</span>`).join('')}</span>`;
}

export function tag(text, { kind = '', ic = '' } = {}) {
  const auto = { ok: 'check', warn: 'triangle-alert', danger: 'octagon-alert' }[kind];
  return `<span class="${cx('c-tag', states(kind))}">${ic || auto ? icon(ic || auto, 11) : ''}${esc(text)}</span>`;
}

export const chip = (text, { removable = false } = {}) => `<span class="c-chip">${esc(text)}${removable ? icon('x', 10) : ''}</span>`;

export function code(text, { copy = true } = {}) {
  return `<div class="c-code"><span class="num">${esc(text)}</span>${copy ? button('Copy', { small: true, ic: 'copy' }) : ''}</div>`;
}

export function kv(key, value, { was = '', cls = '' } = {}) {
  return `<div class="${cx('c-kv', cls)}"><span class="lab">${esc(key)}</span><span class="num">${was ? `<s>${esc(was)}</s>` : ''}${esc(value)}</span></div>`;
}

export function progress(done, total, { state = '' } = {}) {
  let cells = '';
  for (let i = 0; i < total; i++) cells += `<i${i < done ? ' class="on"' : ''}></i>`;
  return `<span class="${cx('c-prog', states(state))}" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}">${cells}</span>`;
}

// ---------------------------------------------------------------- meters
//
// A meter is steps, not a smooth bar. Lit steps are green up to the hot mark,
// amber above it, and the last step is red: it lights at the limit and stays
// lit until clicked.
export function meter(value, { w = 110, h = 6, hot = 0.8, target = null, clipped = false, cls = '' } = {}) {
  const step = 4;
  const n = Math.floor(w / step);
  let o = '';
  for (let i = 0; i < n; i++) {
    const at = (i + 1) / n;
    const last = i === n - 1;
    const lit = last ? clipped : at <= value;
    const colour = !lit ? 'm-off' : last ? 'm-clip' : at > hot ? 'm-hot' : 'm-level';
    o += `<rect class="${colour}" x="${i * step}" width="${step - 1}" height="${h}"/>`;
  }
  if (target !== null) o += `<rect class="m-mark" x="${f(Math.round(n * target) * step - 1)}" y="-2" width="1" height="${h + 4}"/>`;
  return `<svg class="${cx('c-meter', clipped ? 'is-clipped' : value > hot ? 'is-hot' : '', cls)}" width="${n * step - 1}" height="${h}" viewBox="0 0 ${n * step - 1} ${h}" overflow="visible" role="img" aria-label="Level ${Math.round(value * 100)} percent${clipped ? ', clipped' : ''}">${o}</svg>`;
}

// ---------------------------------------------------------------- agent panel pieces

export function message(text, { context = [] } = {}) {
  return `<div class="c-msg">${context.length ? `<div class="c-msg-ctx">${context.map((c) => chip(c)).join('')}</div>` : ''}<p>${esc(text)}</p></div>`;
}

// What the AI says in words: a summary, a question, or what needs a human ear.
export function say(html, { label = 'Groovekeeper' } = {}) {
  return `<div class="c-say">${lab(label)}${html}</div>`;
}

// A moment: one small move at a change of section, which the user keeps or drops. The look of each state, and its word.
export const MOMENTS = { proposed: ['waiting', 'Moment'], asking: ['waiting', 'Moment'], trying: ['now', 'Trying another'], kept: ['kept', 'Kept'], dropped: ['reverted', 'Dropped'] };
export const momentWord = 'A word, such as \u201csofter\u201d, or none';
export function moment(state, where, words, { measured = '', another = true } = {}) {
  const [look, word] = MOMENTS[state];
  const foot =
    state === 'proposed'
      ? `<div class="c-mom-foot">${button('Play it', { ic: 'play', small: true })}${button('Keep', { small: true })}${button('Drop', { small: true })}${another ? button('Try another', { small: true }) : ''}</div>`
      : state === 'asking'
        ? `<div class="c-mom-foot">${input('', { placeholder: momentWord })}${button('Try', { small: true })}</div>`
        : state === 'kept'
          ? `<div class="c-act-links">${link('Play it')}${link('Drop')}</div>`
          : state === 'dropped'
            ? `<div class="c-act-links">${link('Bring back')}</div>`
            : '';
  return `<div class="${cx('c-act', `is-${look}`, 'c-mom')}"><div class="c-act-head">${sign(look)}<span class="c-act-state">${word}</span><span class="c-act-what">${esc(where)}</span></div><p class="c-act-reason">${esc(words)}</p>${measured ? `<p class="c-act-meas num">${esc(measured)}</p>` : ''}${foot}</div>`;
}

export function activity(state, what, { reason = '', measured = '', time = '', links = [] } = {}) {
  return `<div class="${cx('c-act', `is-${state}`)}"><div class="c-act-head">${sign(state)}<span class="c-act-state">${STATES[state]}</span><span class="c-act-what">${esc(what)}</span>${time ? num(time, 'c-act-time') : ''}</div>${reason ? `<p class="c-act-reason">${esc(reason)}</p>` : ''}${measured ? `<p class="c-act-meas num">${esc(measured)}</p>` : ''}${links.length ? `<div class="c-act-links">${links.map(link).join('')}</div>` : ''}</div>`;
}

// A stage that is finished and approved, in one line. Pressed, it folds out to every step of it, as they stood.
export function fold(name, words, { open = false, body = '' } = {}) {
  return `<div class="${cx('c-fold', open && 'is-open')}"><div class="c-fold-head" role="button" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', 12)}${sign('kept', 13)}<span class="c-act-state">${esc(name)}</span><span class="c-fold-words">${esc(words)}</span></div>${open ? `<div class="c-fold-body">${body}</div>` : ''}</div>`;
}

export function stages(items) {
  return `<ol class="c-stages" aria-label="Stages">${items
    .map(([name, state, note], i) => `<li class="${cx('c-stage', `is-${state}`)}"${state === 'now' ? ' aria-current="step"' : ''}><span class="c-stage-sign" title="${STATES[state]}">${sign(state)}</span><span class="c-stage-name">${i + 1} ${esc(name)}</span><span class="c-stage-note">${esc(note)}</span></li>`)
    .join('')}</ol>`;
}

// ---------------------------------------------------------------- tracks and devices

// Where a level stands on its line, from 0 to 1: −60 dB and under at the left end, +6 dB at the right, with more
// room for the levels a mix is made of than for the quiet ones. 0 dB is at 0.826.
export const levelPlace = (db) => Math.round((Math.max(0, Math.min(66, db + 60)) / 66) ** 2 * 1000) / 1000;
const levelText = (db) => (db <= -60 ? 'off' : `${db < -0.04 ? '−' : db > 0.04 ? '+' : ''}${Math.abs(db).toFixed(1)}`);

// A track's level as it is set: a line with a mark on it, and the number. Watch-only, so the mark is a tick and
// not a handle. The line is as long as a fader needs, for the day it becomes one.
export function levelLine(db) {
  return `<span class="c-tr-lvl" title="${db <= -60 ? 'Turned all the way down' : `Level ${levelText(db)} dB`}"><i class="c-tr-lvl-line"><i class="c-tr-lvl-mark" style="left:${Math.round(levelPlace(db) * 1000) / 10}%"></i></i>${num(levelText(db))}</span>`;
}

// Where a track sits from left to right, from -1 to 1: a short line with its middle marked, and a tick.
export function panMark(pan) {
  const part = Math.round(Math.abs(pan) * 100);
  return `<i class="c-tr-pan" title="Pan ${part === 0 ? 'centre' : `${part} ${pan < 0 ? 'L' : 'R'}`}"><i class="c-tr-lvl-mark" style="left:${Math.round((pan + 1) * 500) / 10}%"></i></i>`;
}

// t: { name, kind: audio | bus | return | master, colour, state, locked, solo, muted, selected, level, db, pan }
// db: the level it is set to, on a line between the name and the buttons. withPan: its pan too, where there is room.
export function trackHeader(t, { withMeter = false, withPan = false } = {}) {
  const cls = cx('c-tr', t.kind !== 'audio' && 'is-bus', t.state && `is-${t.state}`, t.locked && 'is-locked', t.selected && 'is-selected', t.muted && 'is-muted');
  const swatch = t.kind === 'audio' ? `<i class="c-tr-sw tk-${t.colour}"></i>` : `<i class="c-tr-sw is-hollow tk-${t.colour}"></i>`;
  const kind = t.kind === 'audio' ? '' : lab(t.kind, 'c-tr-kind');
  const st = t.state ? `<span class="c-tr-state" title="${STATES[t.state]}">${sign(t.state, 13)}</span>` : '';
  const lock = t.kind === 'master' ? '<span class="c-tr-nolock"></span>' : toggle('', { on: !!t.locked, title: `Leave ${t.name} as is` });
  const level = `${t.db === undefined ? '' : levelLine(t.db)}${withPan && t.pan !== undefined ? panMark(t.pan) : ''}${withMeter ? meter(t.level ?? 0.5, { w: 40, h: 4, cls: 'c-tr-meter' }) : ''}`;
  return `<div class="${cls}"${t.depth ? ` style="--in:${t.depth}"` : ''} role="group" aria-label="${esc(t.kind === 'audio' ? t.name : `${t.name}, ${t.kind}`)}"${t.selected ? ' aria-current="true"' : ''}>${swatch}<span class="c-tr-name">${esc(t.name)}</span>${kind}${st}<span class="c-tr-sp"></span>${level}${button('S', { small: true, state: t.solo ? 'on' : '', title: 'Solo, for listening only' })}${button('M', { small: true, state: t.muted ? 'on' : '', title: 'Mute, for listening only' })}${lock}</div>`;
}

// A device on the selected track. state: '' | now | bypassed | missing | crashed.
export function card({ n = '', title, maker = '', state = '', note = '', body = '', wide = false, fixed = false }) {
  const marks = { bypassed: tag('Bypassed'), missing: tag('Not installed', { kind: 'warn' }), crashed: tag('Stopped working', { kind: 'danger' }) }[state] ?? '';
  const sub = maker || marks ? `<div class="c-card-sub">${maker ? lab(maker) : ''}${marks}</div>` : '';
  return `<div class="${cx('c-card', state && `is-${state}`, wide && 'is-wide', fixed && 'is-fixed')}"><div class="c-card-head">${n ? num(String(n), 'c-card-n') : ''}<span class="c-card-title">${esc(title)}</span>${note ? lab(note) : ''}</div>${sub}${body}</div>`;
}

// ---------------------------------------------------------------- floating things

export function tooltip(text, { keys = '' } = {}) {
  return `<span class="c-tip" role="tooltip">${esc(text)}${keys ? num(keys) : ''}</span>`;
}

export function dialog(title, body, buttons, { kind = '' } = {}) {
  return `<div class="${cx('c-dialog', states(kind))}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3><div class="c-dialog-body">${body}</div><div class="c-dialog-btns">${buttons.join('')}</div></div>`;
}

export function toast(text, { kind = '', action = '' } = {}) {
  const ic = { ok: 'check', warn: 'triangle-alert', danger: 'octagon-alert' }[kind] ?? 'info';
  return `<div class="${cx('c-toast', states(kind))}" role="status">${icon(ic, 14)}<span>${esc(text)}</span>${action ? link(action) : ''}</div>`;
}

export function banner(title, text, buttons = [], { kind = 'warn' } = {}) {
  return `<div class="${cx('c-banner', `is-${kind}`)}" role="alert">${icon(kind === 'danger' ? 'octagon-alert' : 'triangle-alert', 16)}<div><b>${esc(title)}</b><span>${esc(text)}</span></div><div class="c-banner-btns">${buttons.join('')}</div></div>`;
}

// Nothing here yet, still loading, or it went wrong: one block for all three.
export function stateBlock(kind, title, text, action = '') {
  const art = {
    empty: `<svg class="c-state-art" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><rect x="4.75" y="4.75" width="30.5" height="30.5" fill="none" stroke-width="1.5" stroke-dasharray="4 3"/></svg>`,
    loading: `<svg class="c-state-art" width="40" height="14" viewBox="0 0 40 14" aria-hidden="true"><rect x="0" y="3" width="8" height="8"/><rect x="13" y="3" width="8" height="8"/><rect class="gk-late" x="26" y="3" width="8" height="8"/></svg>`,
    error: icon('octagon-alert', 28, 'c-state-art'),
  }[kind];
  return `<div class="${cx('c-state', `is-${kind}`)}">${art}<b>${esc(title)}</b><p>${esc(text)}</p>${action}</div>`;
}

export function table(head, rows, { cols = '' } = {}) {
  const style = cols ? ` style="grid-template-columns:${cols}"` : '';
  const row = (cells, cls) => `<div class="${cls}" role="row"${style}>${cells.map((c) => `<span role="cell">${c}</span>`).join('')}</div>`;
  return `<div class="c-table" role="table">${row(head.map((h) => lab(h)), 'c-table-head')}${rows.map((r) => row(r.cells ?? r, cx('c-table-row', r.state && `is-${r.state}`))).join('')}</div>`;
}

export function tabs(items, on) {
  return `<div class="c-tabs" role="tablist">${items.map(([name, ic, note]) => `<span class="${cx('c-tab', name === on && 'is-on')}" role="tab" aria-selected="${name === on}">${icon(ic, 16)}<span>${esc(name)}</span>${note ? note : ''}</span>`).join('')}</div>`;
}

// ---------------------------------------------------------------- CSS

for (const state of Object.keys(STATES)) signInner(state);
const signCss = [...signColours].map(([name, rule]) => `.sg .${name}{${rule}}`).join('');

export const kitCss = tk(`
.gk{font-family:$f-text;font-size:$s-body;line-height:$l-text;font-weight:$w-regular;color:$text;text-align:left;-webkit-font-smoothing:antialiased;cursor:default;-webkit-user-select:none;user-select:none}
/* The pointer says what is under it. A hand: it can be pressed (what is pressed has a role and is a stop for the
   keys; what is not now has neither). The text cursor: it can be typed in, or it is text to read that can be
   marked and copied, such as what the AI wrote and what went wrong. An arrow everywhere else: names, labels
   and numbers of the window are not text to mark. */
.gk :is([role="button"],[role="link"],[role="switch"],[role="radio"],[role="tab"],[role="row"],[role="checkbox"],[role="option"],[role="menuitem"])[tabindex]{cursor:pointer}
.gk :is(.c-msg p,.c-say,.c-act-reason,.c-act-meas,.c-banner>div:not(.c-banner-btns),.c-toast>span,.c-state p,.c-code){cursor:text;-webkit-user-select:text;user-select:text}
.gk :is(.c-msg p,.c-say,.c-act-reason,.c-act-meas,.c-banner>div:not(.c-banner-btns),.c-toast>span,.c-state p,.c-code) .lab{cursor:default;-webkit-user-select:none;user-select:none}
.gk *,.gk *::before,.gk *::after{box-sizing:border-box;margin:0;padding:0}
.gk svg{display:block;flex:none}
.gk ol,.gk ul{list-style:none}
.gk i{font-style:normal}
.gk b{font-weight:$w-strong}
.gk s{color:$muted;margin-right:$sp2}
.gk h3{font-size:$s-title;font-weight:$w-strong;line-height:$l-tight}
.lab{font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;color:$muted;white-space:nowrap;font-weight:$w-regular}
.num{font-family:$f-data;font-variant-numeric:tabular-nums}
.mut{color:$muted}
.sg{color:$text}
${signCss}
.sg-reverted,.sg-paused{color:$muted}
.sg-waiting{color:$warn}
.sg-failed{color:$danger}
.gk-pulse{animation:gk-pulse $d-pulse $ease-step infinite}
.gk-late{animation:gk-late $d-pulse $ease-step infinite}
@keyframes gk-pulse{50%{opacity:.45}}
@keyframes gk-late{50%{transform:translateX(4px)}}
@media (prefers-reduced-motion:reduce){.gk-pulse,.gk-late{animation:none}}
.tk-01{--tk:$color.track.01;--clip:$color.clip.01}.tk-02{--tk:$color.track.02;--clip:$color.clip.02}.tk-03{--tk:$color.track.03;--clip:$color.clip.03}.tk-04{--tk:$color.track.04;--clip:$color.clip.04}
.tk-05{--tk:$color.track.05;--clip:$color.clip.05}.tk-06{--tk:$color.track.06;--clip:$color.clip.06}.tk-07{--tk:$color.track.07;--clip:$color.clip.07}.tk-08{--tk:$color.track.08;--clip:$color.clip.08}
.tk-09{--tk:$color.track.09;--clip:$color.clip.09}.tk-10{--tk:$color.track.10;--clip:$color.clip.10}.tk-11{--tk:$color.track.11;--clip:$color.clip.11}.tk-12{--tk:$color.track.12;--clip:$color.clip.12}
.tk-neutral{--tk:$color.track.neutral;--clip:$color.clip.neutral}

.c-btn{height:$z-control;padding:0 $sp4;display:inline-flex;align-items:center;justify-content:center;gap:$sp3;border:$thin solid $outline;color:$text;font-family:$f-data;font-size:$s-label;font-weight:$w-bold;letter-spacing:$t-label;text-transform:uppercase;white-space:nowrap;flex:none}
.c-btn.is-primary,.c-btn.is-on{background:$accent;border-color:$accent;color:$bg}
.c-btn.is-quiet{border-color:transparent;padding:0 $sp2;text-decoration:underline;text-underline-offset:3px}
.c-btn.is-danger{border-color:$danger;color:$danger}
.c-btn.is-hover{background:$raised}
.c-btn.is-primary.is-hover{background:$accent;text-decoration:underline;text-underline-offset:3px}
.c-btn.is-focus,.c-sw.is-focus i,.c-in.is-focus,.c-choice.is-focus,.c-check.is-focus i,.c-seg.is-focus{outline:$thick solid $focus;outline-offset:2px}
.c-btn.is-disabled{background:none;border:$thin dashed $outline;color:$muted;text-decoration:none}
.c-btn.is-icon{width:$z-control;padding:0}
.c-btn.is-small{height:$z-small;min-width:$z-small;padding:0 $sp2;gap:$sp2;font-weight:$w-regular;color:$muted}
.c-btn.is-small.is-on{color:$bg}
.c-link{color:$accent;text-decoration:underline;text-underline-offset:3px;font-size:$s-small;white-space:nowrap}

.c-sw{display:inline-flex;align-items:center;gap:$sp3;font-size:$s-small;white-space:nowrap;flex:none}
.c-sw i{width:28px;height:14px;border:$thin solid $outline;position:relative;flex:none}
.c-sw i::after{content:"";position:absolute;left:2px;top:2px;width:8px;height:8px;background:$outline}
.c-sw.is-on i{background:$accent;border-color:$accent}
.c-sw.is-on i::after{left:auto;right:2px;background:$bg}
.c-sw.is-disabled{color:$muted}
.c-sw.is-disabled i{border-style:dashed;background:none}
.c-sw.is-disabled i::after{background:none;border:$thin dashed $outline}

.c-in{min-height:$z-control;padding:5px $sp3;border:$thin solid $outline;background:$sunken;color:$text;display:flex;align-items:center;gap:$sp3;min-width:0}
.c-in-v{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.c-in.is-area{align-items:flex-start;min-height:56px}
.c-in.is-area .c-in-v{white-space:normal}
.c-in.is-empty .c-in-v{color:$muted}
.c-in.is-error{border-color:$danger}
.c-in.is-disabled{background:none;border-style:dashed;color:$muted}
.c-in.is-num .c-in-v{font-family:$f-data;font-size:$s-small}
.c-field{display:flex;flex-direction:column;gap:$sp2;min-width:0}
.c-help{font-size:$s-small;color:$muted;display:flex;align-items:center;gap:$sp2}
.c-help.is-error{color:$danger}

.c-choice{border:$thin solid $outline;padding:$sp4;display:grid;grid-template-columns:12px minmax(0,1fr);column-gap:$sp4;align-items:start}
.c-choice .dot{width:12px;height:12px;border:$thin solid $outline;margin-top:3px}
.c-choice-t{font-weight:$w-strong;display:flex;align-items:center;gap:$sp3}
.c-choice p{font-size:$s-small;color:$muted}
.c-choice.is-on{background:$raised;border-color:$accent}
.c-choice.is-on .dot{background:$accent;border-color:$accent;box-shadow:inset 0 0 0 2px $raised}
.c-choice.is-disabled{border-style:dashed}
.c-choice.is-disabled .c-choice-t{color:$muted}
.c-check{display:inline-flex;align-items:center;gap:$sp3;white-space:nowrap}
.c-check i{width:14px;height:14px;border:$thin solid $outline;display:grid;place-items:center;flex:none}
.c-check.is-on i{background:$accent;border-color:$accent;color:$bg}
.c-check.is-disabled{color:$muted}
.c-check.is-disabled i{border-style:dashed}
.c-seg{display:inline-flex;border:$thin solid $outline;flex:none}
.c-seg-item{height:26px;padding:0 $sp4;display:flex;align-items:center;font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;white-space:nowrap}
.c-seg-item+.c-seg-item{border-left:$thin solid $outline}
.c-seg-item.is-on{background:$accent;color:$bg;font-weight:$w-bold}
.c-seg.is-disabled{border-style:dashed;color:$muted}

.c-tag{display:inline-flex;align-items:center;gap:$sp2;height:18px;padding:0 6px;border:$thin solid $line;font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;white-space:nowrap;color:$muted;font-weight:$w-regular;flex:none}
.c-tag.is-ok{color:$ok}
.c-tag.is-warn{color:$warn}
.c-tag.is-danger{color:$danger}
.c-chip{display:inline-flex;align-items:center;gap:$sp2;padding:1px 6px;background:$raised;font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;white-space:nowrap}
.c-code{display:flex;align-items:center;gap:$sp3;padding:$sp3;background:$sunken;border:$thin solid $line}
.c-code .num{flex:1;min-width:0;font-size:$s-small;overflow-wrap:anywhere}
.c-kv{display:flex;justify-content:space-between;align-items:baseline;gap:$sp3;font-size:$s-small;white-space:nowrap}
.c-prog{display:flex;gap:1px;height:8px;width:100%}
.c-prog i{flex:1;background:$line}
.c-prog i.on{background:$text}
.c-prog.is-ai i.on{background:$signal}

.c-meter .m-off{fill:$line}
.c-meter .m-level{fill:$m-level}
.c-meter .m-hot{fill:$m-hot}
.c-meter .m-clip{fill:$m-clip}
.c-meter .m-mark{fill:$m-mark}

.c-msg{align-self:flex-end;max-width:88%;display:flex;flex-direction:column;gap:5px;align-items:flex-start;padding:$sp3 10px;border:$thin solid $outline}
.c-msg-ctx{display:flex;gap:$sp2;flex-wrap:wrap}
.c-say{display:flex;flex-direction:column;gap:$sp2;padding:$sp3 0}
.c-say ul{display:flex;flex-direction:column;gap:3px}
.c-say li{display:flex;gap:$sp3;justify-content:space-between;font-size:$s-small}
.c-say li .num{color:$muted}
.c-act{position:relative;display:flex;flex-direction:column;gap:3px;padding:7px 10px;background:$panel;border:$thin solid $line}
.c-act-head{display:flex;align-items:center;gap:7px}
.c-act-state{font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;font-weight:$w-bold;white-space:nowrap}
.c-act-what{color:$muted;font-size:$s-small;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.c-act-time{margin-left:auto;font-size:$s-label;color:$muted}
.c-act-meas{font-size:$s-label;color:$muted}
.c-act-links{display:flex;gap:14px}
.c-fold{display:flex;flex-direction:column;gap:$sp3}
.c-fold-head{display:flex;align-items:center;gap:7px;padding:5px 10px;border:$thin solid $line;cursor:pointer}
.c-fold-head>.ic{flex:none;color:$muted}
.c-fold-head:hover{border-color:$outline}
.c-fold-words{color:$muted;font-size:$s-small;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.c-fold-body{display:flex;flex-direction:column;gap:$sp3;padding-left:$sp3;border-left:$thin solid $line}
.c-mom-foot{display:flex;gap:6px;margin-top:4px}
.c-mom-foot .c-in{flex:1;min-width:0}
.c-act.is-now{border-color:$outline;background:$raised}
.c-act.is-now .c-act-state{color:$signal}
.c-act.is-reverted .c-act-reason,.c-act.is-reverted .c-act-state{color:$muted}
.c-act.is-failed .c-act-state{color:$danger}
.c-act.is-waiting .c-act-state{color:$warn}
.c-act.is-now::before,.c-act.is-now::after,.c-card.is-now::before,.c-card.is-now::after{content:"";position:absolute;width:$z-bracket;height:$z-bracket;border:$thick solid $signal}
.c-act.is-now::before,.c-card.is-now::before{left:-1px;top:-1px;border-right:0;border-bottom:0}
.c-act.is-now::after,.c-card.is-now::after{right:-1px;bottom:-1px;border-left:0;border-top:0}

.c-stages{display:flex;align-items:stretch;height:38px}
.c-stage{display:grid;grid-template-columns:14px auto;column-gap:7px;align-content:center;align-items:center;padding:0 11px;border:$thin solid $line;margin-left:-1px}
.c-stage-sign{grid-row:1/3}
.c-stage-name{font-family:$f-data;font-size:$s-label;letter-spacing:$t-label;text-transform:uppercase;font-weight:$w-bold;line-height:1.25;white-space:nowrap}
.c-stage-note{grid-column:2;font-size:$s-label;line-height:1.25;color:$muted;white-space:nowrap}
.c-stage.is-now,.c-stage.is-waiting,.c-stage.is-paused,.c-stage.is-failed{border-color:$outline;background:$raised;z-index:1}
.c-stage.is-now .c-stage-note,.c-stage.is-waiting .c-stage-note,.c-stage.is-paused .c-stage-note{color:$text}
.c-stage.is-todo .c-stage-name{color:$muted}

/* (--in: how deep the track stands under a bus it plays into, 0 where it plays into none) */
.c-tr{position:relative;height:var(--row);display:flex;align-items:center;gap:4px;padding:0 $sp3 0 calc(7px + var(--in,0)*$sp4);border-bottom:$thin solid $faint}
.c-tr-sw{width:8px;height:8px;background:var(--tk);flex:none;margin-right:3px}
.c-tr-sw.is-hollow{background:none;border:1.5px solid var(--tk)}
.c-tr-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto}
.c-tr.is-bus .c-tr-name{font-weight:$w-strong}
.c-tr-state{display:flex;flex:none}
.c-tr-sp{flex:1}
.c-tr-nolock{width:26px;flex:none}
.c-tr-lvl{display:flex;align-items:center;gap:4px;flex:none}
.c-tr-lvl .num{width:32px;text-align:right;font-size:$s-label;color:$muted}
.c-tr-lvl-line,.c-tr-pan{position:relative;display:block;flex:none;width:48px;height:9px}
.c-tr-pan{width:24px;margin:0 2px}
.c-tr-lvl-line::before,.c-tr-pan::before{content:"";position:absolute;left:0;right:0;top:4px;height:1px;background:$line}
.c-tr-lvl-line::after,.c-tr-pan::after{content:"";position:absolute;left:82.6%;top:2px;width:1px;height:5px;background:$line}
.c-tr-pan::after{left:50%}
.c-tr-lvl-mark{position:absolute;top:0;width:2px;height:9px;margin-left:-1px;background:$text}
.c-tr .c-sw{margin-left:2px}
.c-tr .c-sw i{width:24px}
.c-tr .c-btn.is-small{width:18px;min-width:18px;height:18px;padding:0}
.c-tr-kind{flex:0 1 auto;min-width:0;overflow:hidden}
.c-tr.is-locked .c-tr-name,.c-tr.is-muted .c-tr-name{color:$muted}
.c-tr.is-selected{background:$raised}
.c-tr.is-now{background:$raised}
.c-tr.is-now .c-tr-sw{border-color:$signal}
.c-tr.is-now::before{content:"";position:absolute;left:0;top:1px;width:9px;height:calc(var(--row) - 3px);border:$thick solid $signal;border-right:0}

.c-card{position:relative;background:$panel;border:$thin solid $line;padding:$sp3 10px;display:flex;flex-direction:column;gap:5px;flex:1 1 0;min-width:0}
.c-card.is-fixed,.c-card.is-wide{flex:none}
.c-card-head{display:flex;align-items:center;gap:7px;margin-bottom:1px;min-height:18px}
.c-card-title{font-weight:$w-strong;white-space:nowrap}
.c-card-n{color:$muted;font-size:$s-label}
.c-card-sub{display:flex;align-items:center;gap:$sp3;flex-wrap:wrap}
.c-card-btns{display:flex;gap:$sp3;flex-wrap:wrap;margin-top:auto}
.c-card.is-now{border-color:$outline;background:$raised}
.c-card.is-bypassed,.c-card.is-missing{border-style:dashed}
.c-card.is-bypassed .c-card-title,.c-card.is-missing .c-card-title{color:$muted}
.c-card.is-crashed{border-color:$danger}
.c-card p{font-size:$s-small;color:$muted}
.c-graph{background:$sunken}
.c-graph text{font-family:$f-data;font-size:$s-label;fill:$muted}
.c-graph .g-tag{fill:$signal;font-weight:$w-bold}
.c-graph .g-line{stroke:$line}
.c-graph .g-tick{stroke:$outline}
.c-graph .g-before{fill:none;stroke:$before;stroke-width:1.4;stroke-dasharray:4 3}
.c-graph .g-after{fill:none;stroke:$after;stroke-width:1.6;stroke-linejoin:round}
.c-graph .g-now{fill:none;stroke:$signal;stroke-width:2;stroke-linejoin:round}
.c-graph .g-fill{fill:$after;opacity:$o-band;stroke:none}
.c-graph .g-fill.is-now{fill:$signal}
.c-graph .g-live{fill:$m-level;opacity:$o-live;stroke:none}
.c-graph .g-band{fill:var(--tk);opacity:$o-band}
.c-graph .g-band-edge{stroke:var(--tk)}
.sw{display:inline-block;width:8px;height:8px;margin-right:6px;background:var(--tk)}

.c-tip{display:inline-flex;align-items:center;gap:$sp3;padding:$sp2 $sp3;background:$raised;border:$thin solid $outline;font-size:$s-small;white-space:nowrap}
.c-tip .num{font-size:$s-label;color:$muted;border:$thin solid $line;padding:0 4px}
.c-dialog{width:440px;background:$panel;border:$thin solid $outline;padding:$sp5;display:flex;flex-direction:column;gap:$sp4}
.c-dialog-body{display:flex;flex-direction:column;gap:$sp3;color:$muted}
.c-dialog-body b{color:$text}
.c-dialog-btns{display:flex;justify-content:flex-end;gap:$sp3;margin-top:$sp2}
.c-dialog.is-danger{border-color:$danger}
.c-scrim{position:absolute;inset:0;background:$bg;opacity:$o-scrim}
.c-toast{display:inline-flex;align-items:center;gap:$sp3;padding:$sp3 $sp4;background:$raised;border:$thin solid $outline;font-size:$s-small}
.c-toast.is-ok>.ic{color:$ok}
.c-toast.is-warn>.ic{color:$warn}
.c-toast.is-danger>.ic{color:$danger}
.c-banner{display:flex;align-items:center;gap:$sp4;padding:$sp3 $sp4;background:$raised;border:$thin solid $outline}
.c-banner>div:first-of-type{flex:1;min-width:0;display:flex;flex-direction:column}
.c-banner span{font-size:$s-small;color:$muted}
.c-banner-btns{display:flex;gap:$sp3;flex:none}
.c-banner.is-warn{border-color:$warn}
.c-banner.is-warn>.ic{color:$warn}
.c-banner.is-danger{border-color:$danger}
.c-banner.is-danger>.ic{color:$danger}
.c-state{display:flex;flex-direction:column;align-items:center;gap:$sp3;text-align:center;padding:$sp6;max-width:340px}
.c-state p{font-size:$s-small;color:$muted}
.c-state-art{margin-bottom:$sp2}
.c-state.is-empty .c-state-art{stroke:$outline}
.c-state.is-loading .c-state-art{fill:$text}
.c-state.is-error .c-state-art{color:$danger}

.c-table{display:flex;flex-direction:column;min-width:0}
.c-table-head,.c-table-row{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:$sp4;align-items:center;padding:0 $sp4}
.c-table-head{height:28px;border-bottom:$thin solid $line}
.c-table-row{min-height:36px;border-bottom:$thin solid $faint}
.c-table-row>span{min-width:0;display:flex;align-items:center;gap:$sp3;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.c-table-row>span>.c-in{flex:1}
.c-table-row.is-selected{background:$raised}
.c-table-row.is-off{color:$muted}
.c-tabs{display:flex;flex-direction:column}
.c-tab{height:36px;display:flex;align-items:center;gap:$sp3;padding:0 $sp4;border-left:$thick solid transparent;color:$muted}
.c-tab.is-on{background:$raised;border-left-color:$accent;color:$text;font-weight:$w-strong}
.c-tab .c-tag{margin-left:auto}
`);
