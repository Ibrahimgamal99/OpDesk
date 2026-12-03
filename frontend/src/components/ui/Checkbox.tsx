import { useEffect, useRef } from 'react';
import type React from 'react';

/**
 * A checkbox: pick this one, among others (rows to act on, scopes, reports to include).
 *
 * `Toggle` is the on/off switch for a setting; this is for membership in a selection.
 * Built on the native input, so keyboard, form and screen-reader behaviour come for free;
 * the accent and size come from tokens. `indeterminate` is the some-but-not-all state of a
 * group or select-all box, which a native checkbox can only show through script.
 */
export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label. Omit only with `ariaLabel` (a table's row-select box). */
  label?: React.ReactNode;
  /** Accessible name when no visible label is shown. */
  ariaLabel?: string;
  indeterminate?: boolean;
  disabled?: boolean;
  className?: string;
}

export function Checkbox({ checked, onChange, label, ariaLabel, indeterminate = false, disabled, className }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate && !checked;
  }, [indeterminate, checked]);

  const input = (
    <input
      ref={ref}
      type="checkbox"
      className="ui-check-input"
      checked={checked}
      disabled={disabled}
      aria-label={label ? undefined : ariaLabel}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
  const cls = ['ui-check', disabled && 'is-disabled', className].filter(Boolean).join(' ');
  if (!label) return <span className={cls}>{input}</span>;
  return (
    <label className={cls}>
      {input}
      <span className="ui-check-label">{label}</span>
    </label>
  );
}
