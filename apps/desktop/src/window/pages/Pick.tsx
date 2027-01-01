// A choice from a list: the drawn field, with the system's own list of choices laid over it. The list itself is
// the system's, since an open list is not drawn.
import { useState } from 'react';
import { Input } from '../../../../../packages/design/src/index.ts';

export interface PickProps {
  /** What a screen reader calls it. */
  label: string;
  /** The name a test finds it by. */
  name: string;
  value: string;
  /** Each choice: its value and its words. */
  choices: ReadonlyArray<readonly [value: string, words: string]>;
  /** Shown when the value is none of the choices. */
  placeholder?: string;
  error?: boolean;
  /** Not to be chosen from now. */
  disabled?: boolean;
  onPick: (value: string) => void;
}

export function Pick({ label, name, value, choices, placeholder = '', error, disabled, onPick }: PickProps) {
  const [focused, setFocused] = useState(false);
  const words = choices.find(([one]) => one === value)?.[1] ?? '';
  return (
    <span className="cmp-pick">
      {/* The drawn field is for the eye: the list over it is the one a screen reader is told of */}
      <span className="cmp-drawn" aria-hidden="true">
        <Input kind="select" value={words} placeholder={placeholder} error={error || undefined} disabled={disabled || undefined} shown={focused ? 'focus' : undefined} />
      </span>
      <select aria-label={label} data-gk={name} disabled={disabled} value={words ? value : ''} onChange={(event) => onPick(event.currentTarget.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
        {!words && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {choices.map(([one, text]) => (
          <option key={one} value={one}>
            {text}
          </option>
        ))}
      </select>
    </span>
  );
}
