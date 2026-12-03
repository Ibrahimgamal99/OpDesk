import { useRef } from 'react';
import type React from 'react';

/**
 * A segmented control: a row of joined buttons, one per option. The one way the app offers
 * "show this as" choices (Chart / Table, Hour / Day / Week, Grid / List...), so they look and
 * behave the same everywhere.
 *
 * Single-select by default, announced as a `radiogroup` of `radio`s with the radio keyboard
 * model: one tab stop (the selected option), and the arrow keys move AND select, mirrored in
 * RTL; Home/End jump to the ends. `multiple` turns it into a row of independent toggles (a
 * `group` of `aria-pressed` buttons), for "which of these" choices such as call directions;
 * there the arrows only move focus and Space/Enter flip the focused one.
 *
 * Variants are props: `size` changes geometry only, `block` stretches it to the row.
 */
export interface ButtonGroupOption<V extends string> {
  value: V;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

interface BaseProps<V extends string> {
  options: ButtonGroupOption<V>[];
  /** Names the control for assistive tech. Translated at the call site. */
  ariaLabel: string;
  size?: 'sm' | 'md';
  /** Fill the row, options sharing the width. */
  block?: boolean;
  disabled?: boolean;
  className?: string;
}

interface SingleProps<V extends string> extends BaseProps<V> {
  multiple?: false;
  value: V;
  onChange: (value: V) => void;
}

interface MultipleProps<V extends string> extends BaseProps<V> {
  multiple: true;
  value: V[];
  onChange: (value: V[]) => void;
}

export type ButtonGroupProps<V extends string> = SingleProps<V> | MultipleProps<V>;

export function ButtonGroup<V extends string>(props: ButtonGroupProps<V>) {
  const { options, ariaLabel, size = 'sm', block, disabled, className } = props;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const isOn = (v: V) => (props.multiple ? props.value.includes(v) : props.value === v);
  const enabled = (i: number) => !disabled && !options[i]?.disabled;

  const pick = (v: V) => {
    if (props.multiple) {
      props.onChange(props.value.includes(v) ? props.value.filter((x) => x !== v) : [...props.value, v]);
    } else if (props.value !== v) {
      props.onChange(v);
    }
  };

  const step = (from: number, delta: number): number => {
    for (let i = from + delta; i >= 0 && i < options.length; i += delta) if (enabled(i)) return i;
    return from;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    let next = -1;
    switch (e.key) {
      case 'ArrowRight': next = step(index, rtl ? -1 : 1); break;
      case 'ArrowLeft': next = step(index, rtl ? 1 : -1); break;
      case 'ArrowDown': next = step(index, 1); break;
      case 'ArrowUp': next = step(index, -1); break;
      case 'Home': next = step(-1, 1); break;
      case 'End': next = step(options.length, -1); break;
      default: return;
    }
    e.preventDefault();
    if (next < 0 || next === index) return;
    refs.current[next]?.focus();
    if (!props.multiple) pick(options[next].value);
  };

  const selectedIndex = options.findIndex((o) => isOn(o.value));
  const tabStop = props.multiple ? -1 : selectedIndex >= 0 ? selectedIndex : options.findIndex((_, i) => enabled(i));

  return (
    <div
      role={props.multiple ? 'group' : 'radiogroup'}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={`ui-segmented${block ? ' ui-segmented--block' : ''}${className ? ` ${className}` : ''}`}
    >
      {options.map((o, i) => {
        const on = isOn(o.value);
        return (
          <button
            key={o.value}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role={props.multiple ? undefined : 'radio'}
            aria-checked={props.multiple ? undefined : on}
            aria-pressed={props.multiple ? on : undefined}
            tabIndex={props.multiple || i === tabStop ? 0 : -1}
            disabled={disabled || o.disabled}
            className={`btn${size === 'sm' ? ' btn-sm' : ''}${on ? ' is-selected' : ''}`}
            onClick={() => pick(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
