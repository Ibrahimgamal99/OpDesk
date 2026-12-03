import { useState } from 'react';
import { CalendarRange, Check, ChevronDown } from 'lucide-react';
import { Popover } from './Popover';

/**
 * The only date-range control. One trigger that reads the current range, opening
 * an anchored panel with the presets and a custom from/to pair.
 *
 * ## Why it is not a chip row any more
 *
 * The control this replaced (`PeriodPicker`) painted every preset as a pill and
 * filled the selected one with --accent-primary. On Analytics that put an
 * accent-filled "Today" pill directly beneath the accent-filled "Overview" tab
 * pill: two different hierarchies — which slice of data, and which view —
 * rendered identically. It also spent five control widths plus a second row on
 * a control that is read far more often than it is changed, and Call History
 * squeezed that same block into its filter grid, where it wrapped. One trigger
 * says what the range IS at a glance, and costs one control width on both.
 *
 * ## Where it lives
 *
 * The header, next to the page's identity — never the filter row. The range is
 * the question a page is answering, not a narrowing of the answer, and a
 * control type has one home. RangePicker deliberately takes no `size` variant
 * for a toolbar, so it cannot drift back down into one on a single screen.
 *
 * Presets are supplied by the caller — this file has no i18n dependency, like
 * the rest of ui/. Build them with `rangePresets(t)` from analyticsUtils so
 * every screen offers the same list.
 */
export interface RangePreset {
  /** Stable identity — also the React key. */
  key: string;
  label: string;
  from: string;
  to: string;
}

export interface RangePickerProps {
  value: { from: string; to: string };
  /** `preset` is the key of the preset row picked; absent for a custom date. */
  onChange: (r: { from: string; to: string }, preset?: string) => void;
  /**
   * The preset rows, or a function that builds them. Pass the function: it is called each
   * time the picker draws (opening it redraws it), so "Today" is today's date even on a page
   * left open overnight. A ready array is only as fresh as the parent's last render.
   */
  presets: RangePreset[] | (() => RangePreset[]);
  /** Names the control for assistive tech. Translated at the call site. */
  label: string;
  /** Heading for the from/to section. Translated at the call site. */
  customLabel: string;
  /** Latest selectable day, ISO, or a function giving it (fresh on every draw). Defaults to open-ended. */
  max?: string | (() => string);
  /** BCP-47 tag for the trigger's date formatting. Defaults to the browser's. */
  locale?: string;
  className?: string;
}

/** "Jul 28" for a single day, "Jul 1 – Jul 28" for a span. */
function formatRange(from: string, to: string, locale?: string): string {
  // Midnight-local, not `new Date('2026-07-28')` — that parses as UTC and prints
  // as the previous day for anyone west of Greenwich.
  const fmt = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const start = fmt.format(new Date(`${from}T00:00:00`));
  if (from === to) return start;
  return `${start} – ${fmt.format(new Date(`${to}T00:00:00`))}`;
}

export function RangePicker({
  value, onChange, presets: presetsIn, label, customLabel, max: maxIn, locale, className,
}: RangePickerProps) {
  const [open, setOpen] = useState(false);
  const presets = typeof presetsIn === 'function' ? presetsIn() : presetsIn;
  const max = typeof maxIn === 'function' ? maxIn() : maxIn;

  const selected = presets.find(p => p.from === value.from && p.to === value.to);
  const current = selected ? selected.label : formatRange(value.from, value.to, locale);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={label}
      minWidth={232}
      // The trigger's home is a page header's trailing slot, so its panel is
      // always wider than it and always near the far edge. Lining the panel's
      // trailing edge up with the trigger's opens it back into the page.
      align="end"
      trigger={({ ref, ...triggerProps }) => (
        <button
          {...triggerProps}
          ref={ref}
          type="button"
          className={`ui-range-trigger${className ? ` ${className}` : ''}`}
          aria-label={`${label}: ${current}`}
        >
          <CalendarRange size={15} className="ui-range-icon" aria-hidden="true" />
          <span className="ui-range-value">{current}</span>
          <ChevronDown size={14} className="ui-range-caret" aria-hidden="true" />
        </button>
      )}
    >
      <div className="ui-range-presets">
        {presets.map(p => (
          <button
            type="button"
            key={p.key}
            className="ui-range-preset"
            aria-pressed={selected?.key === p.key}
            onClick={() => { onChange({ from: p.from, to: p.to }, p.key); setOpen(false); }}
          >
            <span>{p.label}</span>
            {/* Marks the selection instead of filling the row with accent: a
                filled row here would read as the active tab treatment. */}
            {selected?.key === p.key && <Check size={14} aria-hidden="true" />}
          </button>
        ))}
      </div>

      {/* No "Custom" mode to enter — editing either date simply stops matching a
          preset, so the check mark clears itself. One less state to be in. */}
      <div className="ui-range-custom" role="group" aria-label={customLabel}>
        <span className="ui-range-custom-label">{customLabel}</span>
        <div className="ui-range-dates">
          <input
            type="date"
            className="ui-range-date"
            value={value.from}
            max={max}
            aria-label={`${customLabel} — ${value.from}`}
            onChange={e => {
              const from = e.target.value;
              if (!from) return;
              // Keep the pair ordered: dragging `from` past `to` pushes `to`.
              onChange({ from, to: from > value.to ? from : value.to });
            }}
          />
          {/* An en dash, not an arrow: an arrow has to be flipped for RTL, and a
              range separator does not. */}
          <span className="ui-range-arrow" aria-hidden="true">–</span>
          <input
            type="date"
            className="ui-range-date"
            value={value.to}
            max={max}
            aria-label={`${customLabel} — ${value.to}`}
            onChange={e => {
              const to = e.target.value;
              if (!to) return;
              onChange({ from: to < value.from ? to : value.from, to });
            }}
          />
        </div>
      </div>
    </Popover>
  );
}
