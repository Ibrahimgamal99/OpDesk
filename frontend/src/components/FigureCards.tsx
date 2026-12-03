import type React from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, CalendarDays, Minus, Radio, TrendingDown, TrendingUp } from 'lucide-react';
import { Tooltip } from './ui';
import type { kpiTip, RateVerdict } from './analyticsUtils';
import '../styles/direction-cards.css';

/**
 * The figure cards every summary in the app is drawn with (styles/direction-cards.css):
 *
 *   * StatCard   -- one headline figure: the Dashboard's Today row, the Analytics headline
 *                   and Queue service rows.
 *   * FigureCard -- a period total with its sub-counts and a grid of quality figures: the
 *                   Inbound / Outbound cards on the Dashboard and Analytics, and the
 *                   per-queue cards.
 *
 * One implementation of each, so a card, its tones and its delta read the same on every page.
 */

export type Tone = '' | 'success' | 'warn' | 'danger';
export const VERDICT_TONE: Record<RateVerdict, Tone> = { good: 'success', warn: 'warn', bad: 'danger', '': '' };

/** Tooltip props: the sentence, its optional formula line, and the icon's name. */
export type Tip = Partial<ReturnType<typeof kpiTip>> & { content: string };
/** `onClick`: opens the calls behind the figure (the drilldown); the figure becomes a button. */
export interface Part { label: string; n: number; onClick?: () => void }
export interface Metric { key: string; label: string; value: string; tone?: Tone; tip?: Tip; onClick?: () => void }

/** The sub-counts under a figure: "Queue 2 · Direct 1". */
function Parts({ parts }: { parts: Part[] }) {
  const { t } = useTranslation();
  if (parts.length === 0) return null;
  return (
    <div className="dcard-parts">
      {parts.map((p) => p.onClick ? (
        <button key={p.label} type="button" className="dcard-part-link" onClick={p.onClick}
                title={t('analytics.explore.show', 'Show these calls')}>
          {p.label} <b>{p.n.toLocaleString()}</b>
        </button>
      ) : <span key={p.label}>{p.label} <b>{p.n.toLocaleString()}</b></span>)}
    </div>
  );
}

/** The small "open the calls" button in a clickable card's corner: the keyboard's way in. */
function OpenCalls({ label, onClick }: { label: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="dcard-open" onClick={onClick}
            aria-label={t('analytics.explore.openNamed', { name: label, defaultValue: 'Show the {{name}} calls' })}
            title={t('analytics.explore.show', 'Show these calls')}>
      <ArrowUpRight size={14} />
    </button>
  );
}

/** A click anywhere on a card opens its calls, except on the card's own controls. */
function tileClick(open?: () => void) {
  return open ? (e: React.MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button, a, [tabindex], input, select')) return;
    open();
  } : undefined;
}

/**
 * Change against the previous period of the same length. `good` says which direction is
 * an improvement (up for answer rate, down for AHT); left undefined the delta is neutral,
 * because more calls is neither better nor worse on its own.
 */
function Delta({ delta, good }: { delta: number; good?: 'up' | 'down' }) {
  const { t } = useTranslation();
  const Icon = delta > 0 ? TrendingUp : delta < 0 ? TrendingDown : Minus;
  const tone = !good || delta === 0 ? '' : (delta > 0) === (good === 'up') ? ' pos' : ' neg';
  const shown = Number.isInteger(delta) ? delta.toLocaleString() : delta.toFixed(1);
  return (
    <span className={`dcard-delta${tone}`}>
      <Icon size={12} />
      {delta > 0 ? '+' : ''}{shown} {t('analytics.delta.vsPrevPeriod', 'vs previous period')}
    </span>
  );
}

export interface StatCardProps {
  icon: React.ReactNode;
  label: string;
  value: string;
  tip?: Tip;
  /** A sub-line under the figure: "47 in · 25 out", "Contact rate 76.4%". */
  desc?: string;
  delta?: number | null;
  /** Which way the delta is an improvement; omit for a neutral count. */
  good?: 'up' | 'down';
  /** Colours the figure and the top edge: for a figure that is a verdict. */
  tone?: Tone;
  /** Colours only the icon tile, e.g. to match a chart series the card stands for. */
  iconTone?: Tone | 'muted';
  /** Opens the calls behind the figure (Analytics drilldown). The figure becomes a button. */
  onClick?: () => void;
  /** Names that button for assistive tech: "Show these calls". */
  clickLabel?: string;
}

/** One headline figure, as a dcard: icon and title, the figure, then its sub-line. */
export function StatCard({ icon, label, value, tip, desc, delta, good, tone = '', iconTone = '', onClick }: StatCardProps) {
  return (
    <section className={`dcard dcard--stat${tone ? ` ${tone}` : ''}${onClick ? ' dcard--link' : ''}`} aria-label={label} onClick={tileClick(onClick)}>
      <header className="dcard-head">
        <span className={`dcard-icon${iconTone ? ` ${iconTone}` : ''}`}>{icon}</span>
        <h3 className="dcard-title">{label}</h3>
        {tip && <Tooltip {...tip} label={label} />}
        {onClick && <OpenCalls label={label} onClick={onClick} />}
      </header>
      <div className="dcard-stat-value">{value}</div>
      {delta !== null && delta !== undefined && <Delta delta={delta} good={good} />}
      {desc && <div className="dcard-stat-desc">{desc}</div>}
    </section>
  );
}

/** A row of StatCards that wraps to fit, the way the direction cards do. */
export function StatRow({ children }: { children: React.ReactNode }) {
  return <div className="dstats">{children}</div>;
}

export interface FigureCardProps {
  icon: React.ReactNode;
  title: string;
  tip?: Tip;
  /** The count happening right now (Dashboard only), with its own sub-counts. */
  live?: number;
  liveParts?: Part[];
  periodLabel: string;
  period: number | null;
  periodDelta?: number | null;
  periodParts?: Part[];
  metrics: Metric[];
  /** A text flag beside the title, e.g. "Below SLA target". */
  badge?: React.ReactNode;
  /** Opens the calls behind the period figure (Analytics drilldown). */
  onPeriodClick?: () => void;
  periodClickLabel?: string;
}

/**
 * One card of figures: a title, an optional live count, the period's headline number with
 * its sub-counts, then a grid of quality figures.
 */
export function FigureCard({
  icon, title, tip, live, liveParts = [], periodLabel, period, periodDelta, periodParts = [], metrics, badge,
  onPeriodClick, periodClickLabel,
}: FigureCardProps) {
  const { t } = useTranslation();
  return (
    <section className={`dcard${live ? ' live' : ''}`} aria-label={title}>
      <header className="dcard-head">
        <span className="dcard-icon">{icon}</span>
        <h3 className="dcard-title">{title}</h3>
        {tip && <Tooltip {...tip} label={title} />}
        {badge && <span className="dcard-badge">{badge}</span>}
      </header>

      {live !== undefined && (
        <>
          <div className="dcard-block">
            <div className="dcard-line">
              <span className="dcard-kicker live"><Radio size={12} />{t('dashboard.now', 'Now')}</span>
              <span className={`dcard-value${live > 0 ? ' now' : ' idle'}`}>{live}</span>
            </div>
            <Parts parts={liveParts} />
          </div>
          <div className="dcard-divider" />
        </>
      )}

      <div className="dcard-block">
        <div className="dcard-line">
          <span className="dcard-kicker"><CalendarDays size={12} />{periodLabel}</span>
          {onPeriodClick && period !== null ? (
            <button type="button" className="dcard-value dcard-link" onClick={onPeriodClick}
                    title={periodClickLabel} aria-label={periodClickLabel ? `${title}: ${period.toLocaleString()}. ${periodClickLabel}` : undefined}>
              {period.toLocaleString()}
              <ArrowUpRight size={16} className="dcard-link-icon" aria-hidden />
            </button>
          ) : (
            <span className="dcard-value">{period === null ? '—' : period.toLocaleString()}</span>
          )}
        </div>
        {period !== null && periodDelta !== undefined && periodDelta !== null && <Delta delta={periodDelta} />}
        {period !== null && <Parts parts={periodParts} />}
      </div>

      {period !== null && metrics.length > 0 && (
        <dl className="dcard-metrics">
          {metrics.map((m) => (
            <div key={m.key} className={`dcard-metric${m.tone ? ` ${m.tone}` : ''}${m.onClick ? ' dcard-metric--link' : ''}`}
                 onClick={tileClick(m.onClick)}>
              <dt>{m.label}{m.tip && <Tooltip {...m.tip} label={m.label} />}</dt>
              <dd>
                {m.onClick ? (
                  <button type="button" className="dcard-link" onClick={m.onClick}
                          aria-label={`${m.label}: ${m.value}. ${t('analytics.explore.show', 'Show these calls')}`}>
                    {m.value}
                  </button>
                ) : m.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
