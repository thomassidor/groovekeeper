// The components of the design system, as React components.
//
// Each gives the same elements, classes and words as its drawing in docs/identity.html, which is made by
// scripts/identity/kit.mjs. The styles are the drawings' own (components.css, written from the same scripts), so a
// component here looks as it was drawn because it is the same thing. packages/design/test holds each state of
// each component against its drawing.
//
// What these add to the drawings: they can be pressed, by mouse and by keyboard. A part that is given something to
// do can be reached with Tab, and Enter or Space does it. A part that is "not now" can't be reached and does nothing.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { icons, signs, stateWords, type AiState, type IconName } from './icons.ts';

type ClassName = string | false | null | undefined;
const cx = (...names: ClassName[]): string => names.filter(Boolean).join(' ');

/** A state a part is shown in without being in it: for the gallery, where every state is on the page at once. */
export type Shown = 'hover' | 'focus';

// What makes an element do something when pressed. Nothing at all without something to do. What is pressed is
// the part itself, not also what it sits in: solo on a track does not select the track.
function pressable(onPress: (() => void) | undefined, tabStop = true): { tabIndex?: number; onClick?: (event: MouseEvent) => void; onKeyDown?: (event: KeyboardEvent) => void } {
  if (!onPress) return {};
  return {
    // Not a stop for Tab: still pressed by the pointer and the keys, and reached by whatever moves the focus to it
    tabIndex: tabStop ? 0 : -1,
    onClick: (event) => {
      event.stopPropagation();
      onPress();
    },
    onKeyDown: (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      onPress();
    },
  };
}

// ---------------------------------------------------------------- icons and signs

/** A Lucide icon, drawn the Offbeat way: flat line ends, mitred joins, square rectangles. */
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={cx('ic', className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="butt"
      strokeLinejoin="miter"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: icons[name] }}
    />
  );
}

/** One of the AI state signs. Always shown with its word, or with the word as a tooltip. */
export function Sign({ state, size = 14 }: { state: AiState; size?: number }) {
  return <svg className={`sg sg-${state}`} width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true" dangerouslySetInnerHTML={{ __html: signs[state] }} />;
}

// ---------------------------------------------------------------- small pieces

/** What a piece of text can carry beside its words: a name the tests find it by, and a tooltip. */
interface TextProps {
  children: ReactNode;
  className?: string;
  title?: string;
  'data-gk'?: string;
}

/** A small label, set in capitals by the style. */
export function Lab({ children, className, ...rest }: TextProps) {
  return (
    <span className={cx('lab', className)} {...rest}>
      {children}
    </span>
  );
}

/** A number with its unit, a time or a position: in the face where every digit has the same width. */
export function Num({ children, className, ...rest }: TextProps) {
  return (
    <span className={cx('num', className)} {...rest}>
      {children}
    </span>
  );
}

export interface ButtonProps {
  /** Its words. Without any it is an icon alone, and then `title` names it. */
  children?: string;
  /** primary: the one thing to do next on a screen. danger: destroys something. quiet: can be passed over. */
  kind?: 'primary' | 'danger' | 'quiet';
  icon?: IconName;
  small?: boolean;
  /** For screen readers and as a tooltip. */
  title?: string;
  /** Switched on, for a button that stays down. */
  on?: boolean;
  /** Not now: dashed, and does nothing. */
  disabled?: boolean;
  shown?: Shown;
  /** false: Tab passes it by. For one of many alike in a list, where the list has one stop and its own keys to move in it. */
  tabStop?: boolean;
  onPress?: () => void;
}

export function Button({ children, kind, icon, small, title, on, disabled, shown, tabStop, onPress }: ButtonProps) {
  return (
    <span
      className={cx('c-btn', kind && `is-${kind}`, on && 'is-on', disabled && 'is-disabled', shown && `is-${shown}`, small && 'is-small', !children && 'is-icon')}
      role="button"
      aria-disabled={disabled ? 'true' : undefined}
      aria-pressed={on === undefined ? undefined : on}
      aria-label={title}
      title={title}
      {...pressable(disabled ? undefined : onPress, tabStop)}
    >
      {icon && <Icon name={icon} size={small ? 12 : 14} />}
      {children}
    </span>
  );
}

export function Link({ children, onPress }: { children: string; onPress?: () => void }) {
  return (
    <span className="c-link" role="link" {...pressable(onPress)}>
      {children}
    </span>
  );
}

export interface SwitchProps {
  /** Its words. Without any, `title` names it. */
  children?: string;
  on?: boolean;
  disabled?: boolean;
  shown?: Shown;
  title?: string;
  /** What it is for, said when it is pointed at: for a switch without words that is not known by its look. */
  hint?: string;
  /** false: Tab passes it by, as for a Button. */
  tabStop?: boolean;
  onChange?: (on: boolean) => void;
}

/** For something that is on or off at once, with no "apply". */
export function Switch({ children, on = false, disabled, shown, title, hint, tabStop, onChange }: SwitchProps) {
  return (
    <span
      className={cx('c-sw', on && 'is-on', disabled && 'is-disabled', shown && `is-${shown}`)}
      role="switch"
      aria-checked={on}
      aria-disabled={disabled ? 'true' : undefined}
      aria-label={title}
      title={hint}
      {...pressable(disabled || !onChange ? undefined : () => onChange(!on), tabStop)}
    >
      <i />
      {children && <span>{children}</span>}
    </span>
  );
}

export interface InputProps {
  value?: string;
  placeholder?: string;
  /** select: one of a list. num: a value in the data face. area: several lines. */
  kind?: 'select' | 'num' | 'area';
  icon?: IconName;
  unit?: string;
  error?: boolean;
  disabled?: boolean;
  shown?: Shown;
  width?: string;
  /** What it is, for a screen reader, where no Field around it says so. */
  label?: string;
  /** With this it can be typed in. Without, it shows its value. */
  onChange?: (value: string) => void;
  /** For a select: what opens its list. */
  onPress?: () => void;
}

/** Sunken, because it takes something in. */
export function Input({ value = '', placeholder = '', kind, icon, unit, error, disabled, shown, width, label, onChange, onPress }: InputProps) {
  const select = kind === 'select';
  const typed = !disabled && !select && onChange;
  return (
    <span
      className={cx('c-in', kind && `is-${kind}`, !value && 'is-empty', error && 'is-error', disabled && 'is-disabled', shown && `is-${shown}`)}
      role={select ? 'combobox' : typed ? undefined : 'textbox'}
      aria-label={typed ? undefined : label}
      aria-disabled={disabled ? 'true' : undefined}
      style={width ? { width } : undefined}
      {...pressable(disabled || !select ? undefined : onPress)}
    >
      {icon && <Icon name={icon} size={14} />}
      {typed ? (
        kind === 'area' ? (
          <textarea className="c-in-v" value={value} placeholder={placeholder} aria-label={label} onChange={(event) => onChange(event.currentTarget.value)} />
        ) : (
          <input className="c-in-v" type="text" value={value} placeholder={placeholder} aria-label={label} onChange={(event) => onChange(event.currentTarget.value)} />
        )
      ) : (
        <span className="c-in-v">{value || placeholder}</span>
      )}
      {unit && <span className="lab">{unit}</span>}
      {select && <Icon name="chevron-down" size={14} />}
    </span>
  );
}

/** An input with its label, and under it a line of help or what is wrong. */
export function Field({ label, children, help, error }: { label: string; children: ReactNode; help?: string; error?: string }) {
  return (
    <div className="c-field">
      <Lab>{label}</Lab>
      {children}
      {error ? (
        <span className="c-help is-error">
          <Icon name="octagon-alert" size={12} />
          {error}
        </span>
      ) : (
        help && <span className="c-help">{help}</span>
      )}
    </div>
  );
}

export interface ChoiceProps {
  title: string;
  children: string;
  on?: boolean;
  disabled?: boolean;
  shown?: Shown;
  /** A word beside the title, such as "Usual". */
  tag?: string;
  onPress?: () => void;
}

/** One of a few, with a sentence each. */
export function Choice({ title, children, on = false, disabled, shown, tag, onPress }: ChoiceProps) {
  return (
    <div className={cx('c-choice', on && 'is-on', disabled && 'is-disabled', shown && `is-${shown}`)} role="radio" aria-checked={on} aria-disabled={disabled ? 'true' : undefined} {...pressable(disabled ? undefined : onPress)}>
      <i className="dot" />
      <div>
        <div className="c-choice-t">
          {title}
          {tag && <Tag>{tag}</Tag>}
        </div>
        <p>{children}</p>
      </div>
    </div>
  );
}

/** Several of a few. */
export function Check({ children, on = false, disabled, shown, onChange }: { children: string; on?: boolean; disabled?: boolean; shown?: Shown; onChange?: (on: boolean) => void }) {
  return (
    <span
      className={cx('c-check', on && 'is-on', disabled && 'is-disabled', shown && `is-${shown}`)}
      role="checkbox"
      aria-checked={on}
      aria-disabled={disabled ? 'true' : undefined}
      {...pressable(disabled || !onChange ? undefined : () => onChange(!on))}
    >
      <i>{on && <Icon name="check" size={10} />}</i>
      {children}
    </span>
  );
}

/** One of a few short words. */
export function Segments({ items, on, disabled, shown, onChange }: { items: readonly string[]; on: string; disabled?: boolean; shown?: Shown; onChange?: (item: string) => void }) {
  return (
    <span className={cx('c-seg', disabled && 'is-disabled', shown && `is-${shown}`)} role="radiogroup" aria-disabled={disabled ? 'true' : undefined}>
      {items.map((item) => (
        <span key={item} className={cx('c-seg-item', item === on && 'is-on')} role="radio" aria-checked={item === on} {...pressable(disabled || !onChange ? undefined : () => onChange(item))}>
          {item}
        </span>
      ))}
    </span>
  );
}

const tagIcons = { ok: 'check', warn: 'triangle-alert', danger: 'octagon-alert' } as const;

/** A small fact. With a status colour it always has its sign. */
export function Tag({ children, kind, icon }: { children: string; kind?: 'ok' | 'warn' | 'danger'; icon?: IconName }) {
  const sign = icon ?? (kind && tagIcons[kind]);
  return (
    <span className={cx('c-tag', kind && `is-${kind}`)}>
      {sign && <Icon name={sign} size={11} />}
      {children}
    </span>
  );
}

/** What the user pointed at. */
export function Chip({ children, removable }: { children: string; removable?: boolean }) {
  return (
    <span className="c-chip">
      {children}
      {removable && <Icon name="x" size={10} />}
    </span>
  );
}

/** Something to copy. */
export function Code({ children, onCopy, copy = true }: { children: string; copy?: boolean; onCopy?: () => void }) {
  return (
    <div className="c-code">
      <span className="num">{children}</span>
      {copy && (
        <Button small icon="copy" onPress={onCopy}>
          Copy
        </Button>
      )}
    </div>
  );
}

/** A name and its value. `was` is the value before, struck through. */
export function KeyValue({ name, value, was, className }: { name: string; value: string; was?: string; className?: string }) {
  return (
    <div className={cx('c-kv', className)}>
      <span className="lab">{name}</span>
      <span className="num">
        {was && <s>{was}</s>}
        {value}
      </span>
    </div>
  );
}

/** Progress, in steps. `ai`: of the AI, in the signal colour. */
export function Progress({ done, total, ai }: { done: number; total: number; ai?: boolean }) {
  return (
    <span className={cx('c-prog', ai && 'is-ai')} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className={i < done ? 'on' : undefined} />
      ))}
    </span>
  );
}

// ---------------------------------------------------------------- meters

const oneDecimal = (n: number): number => Number(n.toFixed(1));

export interface MeterProps {
  /** From 0 to 1. */
  value: number;
  width?: number;
  height?: number;
  /** From where it is amber. */
  hot?: number;
  /** Where the target is, from 0 to 1: a mark, not a colour. */
  target?: number;
  /** The last step, red: it lit at the limit and stays lit. */
  clipped?: boolean;
  className?: string;
}

/** A meter is steps, not a smooth bar. Green up to the hot mark, amber above it, and the last step is red. */
export function Meter({ value, width = 110, height = 6, hot = 0.8, target, clipped = false, className }: MeterProps) {
  const step = 4;
  const n = Math.floor(width / step);
  return (
    <svg
      className={cx('c-meter', clipped ? 'is-clipped' : value > hot ? 'is-hot' : '', className)}
      width={n * step - 1}
      height={height}
      viewBox={`0 0 ${n * step - 1} ${height}`}
      overflow="visible"
      role="img"
      aria-label={`Level ${Math.round(value * 100)} percent${clipped ? ', clipped' : ''}`}
    >
      {Array.from({ length: n }, (_, i) => {
        const at = (i + 1) / n;
        const last = i === n - 1;
        const lit = last ? clipped : at <= value;
        return <rect key={i} className={!lit ? 'm-off' : last ? 'm-clip' : at > hot ? 'm-hot' : 'm-level'} x={i * step} width={step - 1} height={height} />;
      })}
      {target !== undefined && <rect className="m-mark" x={oneDecimal(Math.round(n * target) * step - 1)} y={-2} width={1} height={height + 4} />}
    </svg>
  );
}

// ---------------------------------------------------------------- agent panel pieces

/** What the user said, with what they pointed at. */
export function Message({ children, context = [] }: { children: string; context?: readonly string[] }) {
  return (
    <div className="c-msg">
      {context.length > 0 && (
        <div className="c-msg-ctx">
          {context.map((item) => (
            <Chip key={item}>{item}</Chip>
          ))}
        </div>
      )}
      <p>{children}</p>
    </div>
  );
}

/** What the AI says in words: a summary, a question, or what needs a human ear. */
export function Say({ children, label = 'Groovekeeper' }: { children: ReactNode; label?: string }) {
  return (
    <div className="c-say">
      <Lab>{label}</Lab>
      {children}
    </div>
  );
}

export interface ActivityProps {
  state: Exclude<AiState, 'todo'>;
  /** Track and device: "Guitars · EQ". */
  what: string;
  /** Why, in one sentence. */
  reason?: string;
  /** What was measured, before and after. */
  measured?: string;
  time?: string;
  links?: ReadonlyArray<{ label: string; onPress?: () => void }>;
}

/** One action of the AI: what, why, and what was measured. Always those three. */
export function Activity({ state, what, reason, measured, time, links = [] }: ActivityProps) {
  return (
    <div className={`c-act is-${state}`}>
      <div className="c-act-head">
        <Sign state={state} />
        <span className="c-act-state">{stateWords[state]}</span>
        <span className="c-act-what">{what}</span>
        {time && <Num className="c-act-time">{time}</Num>}
      </div>
      {reason && <p className="c-act-reason">{reason}</p>}
      {measured && <p className="c-act-meas num">{measured}</p>}
      {links.length > 0 && (
        <div className="c-act-links">
          {links.map((link) => (
            <Link key={link.label} onPress={link.onPress}>
              {link.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export interface FoldProps {
  /** The stage: "Mix". */
  name: string;
  /** What it came to: "23 edits kept, 1 reverted". */
  words: string;
  open?: boolean;
  onToggle?: () => void;
  /** Every step of it, shown when it is open. */
  children?: ReactNode;
}

/** A stage that is finished and approved, in one line. Pressed, it folds out to every step of it, as they stood. */
export function Fold({ name, words, open = false, onToggle, children }: FoldProps) {
  return (
    <div className={`c-fold${open ? ' is-open' : ''}`}>
      <div className="c-fold-head" role="button" aria-expanded={open} {...pressable(onToggle)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
        <Sign state="kept" size={13} />
        <span className="c-act-state">{name}</span>
        <span className="c-fold-words">{words}</span>
      </div>
      {open && <div className="c-fold-body">{children}</div>}
    </div>
  );
}

export interface MomentProps {
  /** proposed: waiting for the user's word. asking: what another one should be like. trying: another is being made. */
  state: 'proposed' | 'asking' | 'trying' | 'kept' | 'dropped';
  /** Where it is: "Into Chorus 1 \u00b7 bar 25". */
  where: string;
  /** What it does, in a sentence. */
  words: string;
  /** What was measured, before and with it. */
  measured?: string;
  /** false: another move can't be asked for now, and there is no button for it. */
  another?: boolean;
  /** asking: the user's word for the next try, and what takes it. */
  word?: string;
  onWord?: (word: string) => void;
  onPlay?: () => void;
  onKeep?: () => void;
  onDrop?: () => void;
  /** "Try another" was pressed: the card asks for a word. */
  onAnother?: () => void;
  /** The word is given, or none: another move is made. */
  onTry?: () => void;
  /** Escape, while asked for a word. */
  onCancel?: () => void;
  onBack?: () => void;
}

const momentLooks: Record<MomentProps['state'], [Exclude<AiState, 'todo'>, string]> = { proposed: ['waiting', 'Moment'], asking: ['waiting', 'Moment'], trying: ['now', 'Trying another'], kept: ['kept', 'Kept'], dropped: ['reverted', 'Dropped'] };
export const momentWord = 'A word, such as \u201csofter\u201d, or none';

/** One small move at a change of section: what it does, what was measured, and the user's word on it. */
export function Moment({ state, where, words, measured, another = true, word = '', onWord, onPlay, onKeep, onDrop, onAnother, onTry, onCancel, onBack }: MomentProps) {
  const [look, stateWord] = momentLooks[state];
  const byKey = (event: KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onTry?.();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      onCancel?.();
    }
  };
  return (
    <div className={`c-act is-${look} c-mom`}>
      <div className="c-act-head">
        <Sign state={look} />
        <span className="c-act-state">{stateWord}</span>
        <span className="c-act-what">{where}</span>
      </div>
      <p className="c-act-reason">{words}</p>
      {measured && <p className="c-act-meas num">{measured}</p>}
      {state === 'proposed' && (
        <div className="c-mom-foot">
          <Button small icon="play" onPress={onPlay}>
            Play it
          </Button>
          <Button small onPress={onKeep}>
            Keep
          </Button>
          <Button small onPress={onDrop}>
            Drop
          </Button>
          {another && (
            <Button small onPress={onAnother}>
              Try another
            </Button>
          )}
        </div>
      )}
      {state === 'asking' && (
        <div className="c-mom-foot" onKeyDown={byKey}>
          <Input value={word} placeholder={momentWord} label={onWord ? 'A word for the next try' : undefined} onChange={onWord} />
          <Button small onPress={onTry}>
            Try
          </Button>
        </div>
      )}
      {state === 'kept' && (
        <div className="c-act-links">
          <Link onPress={onPlay}>Play it</Link>
          <Link onPress={onDrop}>Drop</Link>
        </div>
      )}
      {state === 'dropped' && (
        <div className="c-act-links">
          <Link onPress={onBack}>Bring back</Link>
        </div>
      )}
    </div>
  );
}

export interface Stage {
  name: string;
  state: AiState;
  note: string;
}

/** The stages, always all of them, always in this order. */
export function Stages({ items }: { items: readonly Stage[] }) {
  return (
    <ol className="c-stages" aria-label="Stages">
      {items.map((stage, i) => (
        <li key={stage.name} className={`c-stage is-${stage.state}`} aria-current={stage.state === 'now' ? 'step' : undefined}>
          <span className="c-stage-sign" title={stateWords[stage.state]}>
            <Sign state={stage.state} />
          </span>
          <span className="c-stage-name">{`${i + 1} ${stage.name}`}</span>
          <span className="c-stage-note">{stage.note}</span>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- tracks and devices

export interface TrackHeaderProps {
  name: string;
  kind: 'audio' | 'bus' | 'return' | 'master';
  /** One of the twelve track colours, "01" to "12", or "neutral". */
  colour: string;
  /** What the AI is doing to it, or did. */
  state?: AiState;
  /** How deep it stands under a bus it plays into: 1 for a track of a bus, 0 or nothing for one that plays into none. */
  depth?: number;
  /** Left as is: the AI does not touch it. */
  locked?: boolean;
  solo?: boolean;
  muted?: boolean;
  selected?: boolean;
  /** The level the track is set to, in dB: shown on a line with a mark, and as a number. Not moved here. */
  volumeDb?: number;
  /** Where the track sits from left to right, from -1 to 1: shown where the row has room for it. */
  pan?: number;
  /** In the app: the level line itself (and the pan), which follows the track's volume curve. In place of `volumeDb` and `pan`. */
  levelLine?: ReactNode;
  /** With a meter, as on a large screen: its level from 0 to 1. */
  level?: number;
  withMeter?: boolean;
  /** In the app: the meter itself, which follows the track's level while the song plays. In place of `withMeter`. */
  meter?: ReactNode;
  /**
   * In the app, where the row is one of many and is worked: a name that is cut says itself in full when pointed
   * at, solo, mute and the switch each say which track they are of and what they are for, and the master, which
   * is everything and has no solo, shows its S as "not now".
   */
  hints?: boolean;
  /**
   * false: Tab passes the row's buttons and its switch by. In a list of many tracks one row is the stop (the picked
   * one), and the list's own keys go from row to row.
   */
  tabStop?: boolean;
  onSolo?: () => void;
  onMute?: () => void;
  onLock?: (locked: boolean) => void;
  onSelect?: () => void;
  /** With it, the name can be changed where it stands: a double click on it, or F2 on the row, then Enter. */
  onRename?: (name: string) => void;
}

/**
 * Where a level stands on its line, from 0 to 1: −60 dB and under at the left end, +6 dB at the right, with more
 * room for the levels a mix is made of than for the quiet ones. 0 dB is at 0.826.
 */
export const levelPlace = (db: number): number => Math.round((Math.max(0, Math.min(66, db + 60)) / 66) ** 2 * 1000) / 1000;
const levelText = (db: number): string => (db <= -60 ? 'off' : `${db < -0.04 ? '−' : db > 0.04 ? '+' : ''}${Math.abs(db).toFixed(1)}`);

/**
 * A track's level as it is set: a line with a mark on it, and the number. Watch-only, so the mark is a tick and
 * not a handle. The line is as long as a fader needs, for the day it becomes one.
 */
export function LevelLine({ db }: { db: number }) {
  return (
    <span className="c-tr-lvl" title={db <= -60 ? 'Turned all the way down' : `Level ${levelText(db)} dB`}>
      <i className="c-tr-lvl-line">
        <i className="c-tr-lvl-mark" style={{ left: `${Math.round(levelPlace(db) * 1000) / 10}%` }} />
      </i>
      <Num>{levelText(db)}</Num>
    </span>
  );
}

/** Where a track sits from left to right, from -1 to 1: a short line with its middle marked, and a tick. */
export function PanMark({ pan }: { pan: number }) {
  const part = Math.round(Math.abs(pan) * 100);
  return (
    <i className="c-tr-pan" title={`Pan ${part === 0 ? 'centre' : `${part} ${pan < 0 ? 'L' : 'R'}`}`}>
      <i className="c-tr-lvl-mark" style={{ left: `${Math.round((pan + 1) * 500) / 10}%` }} />
    </i>
  );
}

/** A track's name on the left of its lane. Solo and mute are for listening only; "as is" locks it against the AI. */
export function TrackHeader({ name, kind, colour, state, depth, locked, solo, muted, selected, volumeDb, pan, levelLine, level, withMeter, meter, hints, tabStop, onSolo, onMute, onLock, onSelect, onRename }: TrackHeaderProps) {
  const noSolo = hints && kind === 'master';
  // The name as it is being typed, while it is being changed
  const [typed, setTyped] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  // The field ends once: Escape takes it away, which it also loses the focus by, and that is not a second word
  const ended = useRef(false);
  useEffect(() => {
    if (typed !== null) ended.current = false;
  }, [typed !== null]);
  const rename = (keep: boolean, byKey = false): void => {
    if (typed === null || ended.current) return;
    ended.current = true;
    const next = typed.trim();
    setTyped(null);
    if (keep && next && next !== name) onRename?.(next);
    // Ended by a key, the keys stay with the row: its F2 and its buttons are reached from where one was. (Ended by
    // a press somewhere else, they are where that press put them.)
    if (!byKey) return;
    const button = row.current?.querySelector<HTMLElement>('[tabindex="0"]');
    requestAnimationFrame(() => (button ?? row.current)?.focus());
  };
  // A press on one of the row's buttons or on its switch is never a press on the row, also when that one can't
  // be pressed now: the master's S does not pick the master
  const select = onSelect
    ? (event: MouseEvent): void => {
        if (!(event.target as Element).closest('.c-btn, .c-sw')) onSelect();
      }
    : undefined;
  return (
    <div
      ref={row}
      className={cx('c-tr', kind !== 'audio' && 'is-bus', state && `is-${state}`, locked && 'is-locked', selected && 'is-selected', muted && 'is-muted')}
      style={depth ? ({ '--in': depth } as CSSProperties) : undefined}
      // To a screen reader: one thing with the track's name, which holds its buttons, and says so when it is the picked one
      role="group"
      aria-label={kind === 'audio' ? name : `${name}, ${kind}`}
      aria-current={selected ? 'true' : undefined}
      onClick={select}
      onKeyDown={
        onRename
          ? (event) => {
              if (event.key !== 'F2' || typed !== null) return;
              event.preventDefault();
              setTyped(name);
            }
          : undefined
      }
    >
      <i className={cx('c-tr-sw', kind !== 'audio' && 'is-hollow', `tk-${colour}`)} />
      {typed !== null ? (
        <input
          className="c-tr-rename"
          aria-label={`The name of ${name}`}
          value={typed}
          maxLength={80}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onClick={(event) => event.stopPropagation()}
          // The keys are the field's own while it is there: none of them moves playback or goes to another row
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') rename(true, true);
            if (event.key === 'Escape') rename(false, true);
          }}
          onBlur={() => rename(true)}
        />
      ) : (
        <span className="c-tr-name" title={hints ? (onRename ? `${name}. Double-click to rename (F2)` : name) : undefined} onDoubleClick={onRename ? () => setTyped(name) : undefined}>
          {name}
        </span>
      )}
      {kind !== 'audio' && <Lab className="c-tr-kind">{kind}</Lab>}
      {state && (
        <span className="c-tr-state" title={stateWords[state]}>
          <Sign state={state} size={13} />
        </span>
      )}
      <span className="c-tr-sp" />
      {levelLine ?? (
        <>
          {volumeDb !== undefined && <LevelLine db={volumeDb} />}
          {pan !== undefined && <PanMark pan={pan} />}
        </>
      )}
      {meter ?? (withMeter && <Meter value={level ?? 0.5} width={40} height={4} className="c-tr-meter" />)}
      <Button small on={noSolo ? undefined : !!solo} disabled={noSolo} title={noSolo ? 'The master is everything: it has no solo' : hints ? `Solo ${name}, for listening only` : 'Solo, for listening only'} tabStop={tabStop} onPress={onSolo}>
        S
      </Button>
      <Button small on={!!muted} title={hints ? `Mute ${name}, for listening only` : 'Mute, for listening only'} tabStop={tabStop} onPress={onMute}>
        M
      </Button>
      {kind === 'master' ? (
        <span className="c-tr-nolock" />
      ) : (
        <Switch on={!!locked} title={`Leave ${name} as is`} hint={hints ? `Leave ${name} as is: the AI does not change it` : undefined} tabStop={tabStop} onChange={onLock} />
      )}
    </div>
  );
}

export interface CardProps {
  /** Its place in the chain. */
  n?: number;
  title: string;
  /** For a third-party plugin: "VST3". */
  maker?: string;
  state?: 'now' | 'bypassed' | 'missing' | 'crashed';
  /** A few words beside the title. */
  note?: string;
  wide?: boolean;
  fixed?: boolean;
  children?: ReactNode;
}

/** A device on the selected track. Values are text: the AI sets them, the user reads them. */
export function Card({ n, title, maker, state, note, wide, fixed, children }: CardProps) {
  const mark =
    state === 'bypassed' ? <Tag>Bypassed</Tag> : state === 'missing' ? <Tag kind="warn">Not installed</Tag> : state === 'crashed' ? <Tag kind="danger">Stopped working</Tag> : null;
  return (
    <div className={cx('c-card', state && `is-${state}`, wide && 'is-wide', fixed && 'is-fixed')}>
      <div className="c-card-head">
        {n !== undefined && <Num className="c-card-n">{String(n)}</Num>}
        <span className="c-card-title">{title}</span>
        {note && <Lab>{note}</Lab>}
      </div>
      {(maker || mark) && (
        <div className="c-card-sub">
          {maker && <Lab>{maker}</Lab>}
          {mark}
        </div>
      )}
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- floating things

/** Names a thing. */
export function Tooltip({ children, keys }: { children: string; keys?: string }) {
  return (
    <span className="c-tip" role="tooltip">
      {children}
      {keys && <Num>{keys}</Num>}
    </span>
  );
}

/** Asks before something that cannot be undone. */
export function Dialog({ title, children, buttons, danger }: { title: string; children: ReactNode; buttons: ReactNode; danger?: boolean }) {
  return (
    <div className={cx('c-dialog', danger && 'is-danger')} role="dialog" aria-modal="true" aria-label={title}>
      <h3>{title}</h3>
      <div className="c-dialog-body">{children}</div>
      <div className="c-dialog-btns">{buttons}</div>
    </div>
  );
}

const toastIcons = { ok: 'check', warn: 'triangle-alert', danger: 'octagon-alert' } as const;

/** Says something happened, and goes away. */
export function Toast({ children, kind, action, onAction }: { children: string; kind?: 'ok' | 'warn' | 'danger'; action?: string; onAction?: () => void }) {
  return (
    <div className={cx('c-toast', kind && `is-${kind}`)} role="status">
      <Icon name={kind ? toastIcons[kind] : 'info'} size={14} />
      <span>{children}</span>
      {action && <Link onPress={onAction}>{action}</Link>}
    </div>
  );
}

/** Stays until the thing is dealt with. */
export function Banner({ title, children, buttons, kind = 'warn' }: { title: string; children: string; buttons?: ReactNode; kind?: 'warn' | 'danger' }) {
  return (
    <div className={`c-banner is-${kind}`} role="alert">
      <Icon name={kind === 'danger' ? 'octagon-alert' : 'triangle-alert'} size={16} />
      <div>
        <b>{title}</b>
        <span>{children}</span>
      </div>
      <div className="c-banner-btns">{buttons}</div>
    </div>
  );
}

/** Nothing here yet, still loading, or it went wrong: one block for all three. */
export function StateBlock({ kind, title, children, action }: { kind: 'empty' | 'loading' | 'error'; title: string; children: string; action?: ReactNode }) {
  return (
    <div className={`c-state is-${kind}`}>
      {kind === 'empty' && (
        <svg className="c-state-art" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
          <rect x="4.75" y="4.75" width="30.5" height="30.5" fill="none" strokeWidth="1.5" strokeDasharray="4 3" />
        </svg>
      )}
      {kind === 'loading' && (
        <svg className="c-state-art" width="40" height="14" viewBox="0 0 40 14" aria-hidden="true">
          <rect x="0" y="3" width="8" height="8" />
          <rect x="13" y="3" width="8" height="8" />
          <rect className="gk-late" x="26" y="3" width="8" height="8" />
        </svg>
      )}
      {kind === 'error' && <Icon name="octagon-alert" size={28} className="c-state-art" />}
      <b>{title}</b>
      <p>{children}</p>
      {action}
    </div>
  );
}

export interface TableRow {
  cells: readonly ReactNode[];
  state?: 'selected' | 'off';
  /** A row that opens something when it is pressed. */
  onPress?: () => void;
  /** Said when the row is pointed at: what a cell had no room for. */
  title?: string;
}

/** Rows with the same things in the same places. `columns` is the widths, as CSS grid has them. */
export function Table({ head, rows, columns }: { head: readonly string[]; rows: readonly TableRow[]; columns?: string }) {
  const style: CSSProperties | undefined = columns ? { gridTemplateColumns: columns } : undefined;
  return (
    <div className="c-table" role="table">
      <div className="c-table-head" role="row" style={style}>
        {head.map((name) => (
          <span key={name} role="cell">
            <Lab>{name}</Lab>
          </span>
        ))}
      </div>
      {rows.map((row, i) => (
        <div key={i} className={cx('c-table-row', row.state && `is-${row.state}`, row.onPress && 'is-press')} role="row" style={style} title={row.title} {...pressable(row.onPress)}>
          {row.cells.map((cell, j) => (
            <span key={j} role="cell">
              {cell}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

export interface Tab {
  name: string;
  icon: IconName;
  note?: ReactNode;
}

export function Tabs({ items, on, onChange }: { items: readonly Tab[]; on: string; onChange?: (name: string) => void }) {
  return (
    <div className="c-tabs" role="tablist">
      {items.map((tab) => (
        <span key={tab.name} className={cx('c-tab', tab.name === on && 'is-on')} role="tab" aria-selected={tab.name === on} {...pressable(onChange ? () => onChange(tab.name) : undefined)}>
          <Icon name={tab.icon} size={16} />
          <span>{tab.name}</span>
          {tab.note}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- the way in

/** Where the user is on the way from files to a running project. `on` counts from 0. */
export function Steps({ items, on }: { items: readonly string[]; on: number }) {
  return (
    <ol className="c-steps" aria-label="Steps">
      {items.map((name, i) => (
        <li key={name} className={cx('c-step', i === on && 'is-on', i < on && 'is-done')} aria-current={i === on ? 'step' : undefined}>
          <Num>{String(i + 1)}</Num>
          {name}
        </li>
      ))}
    </ol>
  );
}

/** A large thing to press, with a picture, a name and one sentence. */
export function Action({ icon, title, children, shown, onPress }: { icon: IconName; title: string; children: string; shown?: Shown; onPress?: () => void }) {
  return (
    <div className={cx('c-action', shown && `is-${shown}`)} role="button" {...pressable(onPress)}>
      <Icon name={icon} size={24} />
      <div>
        <b>{title}</b>
        <p>{children}</p>
      </div>
      <Icon name="chevron-right" size={16} />
    </div>
  );
}

/** Where files are dropped. `over`: with files held over it. */
export function Drop({ children, over }: { children: string; over?: boolean }) {
  return (
    <div className={cx('c-drop', over && 'is-over')}>
      <Icon name="import" size={16} />
      <span>{children}</span>
    </div>
  );
}

/** One step of work the app does itself (not the AI). */
export function Task({ state, title, note, children }: { state: 'done' | 'doing' | 'todo' | 'problem' | 'failed'; title: string; note?: string; children?: ReactNode }) {
  return (
    <div className={`c-task is-${state}`}>
      <span className="c-task-sign">
        {state === 'done' && <Icon name="check" size={14} />}
        {state === 'doing' && (
          <svg className="c-task-doing" width="20" height="14" viewBox="0 0 20 14" aria-hidden="true">
            <rect x="0" y="5" width="4" height="4" />
            <rect x="6" y="5" width="4" height="4" />
            <rect className="gk-late" x="12" y="5" width="4" height="4" />
          </svg>
        )}
        {state === 'todo' && <Sign state="todo" />}
        {state === 'problem' && <Icon name="triangle-alert" size={14} />}
        {state === 'failed' && <Icon name="octagon-alert" size={14} />}
      </span>
      <div>
        <b>{title}</b>
        {note && <p>{note}</p>}
        {children}
      </div>
    </div>
  );
}

/** A thing worth knowing, with its picture. */
export function Note({ icon, children, kind }: { icon: IconName; children: ReactNode; kind?: string }) {
  return (
    <div className={cx('c-note', kind && `is-${kind}`)}>
      <Icon name={icon} size={16} />
      <div>{children}</div>
    </div>
  );
}
