import { useState } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { ListChecks, PhoneOff } from 'lucide-react';
import type { CallMixResponse, EndedByCounts, WeekHourMatrices } from '../types';
import { Card, SegmentedBar, Tooltip } from './ui';
import { ChartOrTable, seriesColumns } from './ChartOrTable';
import { callStatusColor, callStatusLabel } from './callStatus';
import { analyticsGet, buildDateParams, kpiTip, useAnalyticsFetch, type DateRange } from './analyticsUtils';
import { useOpenCalls } from '../lib/callExplore';
import { Heatmap } from './AnalyticsQueues';

const axisTick = { fill: 'var(--text-muted)', fontSize: 11 };

/** A card title with its explanation, as the other Analytics cards carry. */
function Title({ label, tipKey, tip }: { label: string; tipKey: string; tip: string }) {
  const { t } = useTranslation();
  return (
    <span className="u-inline-row u-gap-1h">
      {label}
      <Tooltip {...kpiTip(t, tipKey, label, undefined, { text: tip })} />
    </span>
  );
}

/** One read of /api/analytics/call-mix per period, shared by the two cards below. */
const mixCache = new Map<string, Promise<CallMixResponse>>();
function useCallMix(dateRange: DateRange) {
  return useAnalyticsFetch(() => {
    const key = `${dateRange.from}|${dateRange.to}`;
    let p = mixCache.get(key);
    if (!p) {
      p = analyticsGet<CallMixResponse>(`/api/analytics/call-mix?${buildDateParams(dateRange.from, dateRange.to)}`);
      mixCache.set(key, p);
      p.catch(() => mixCache.delete(key));
      // Fresh on the next visit: a cached answer only spans one render of the page.
      setTimeout(() => mixCache.delete(key), 30_000);
    }
    return p;
  }, [dateRange]);
}

type HeatView = 'all' | 'inbound' | 'unanswered' | 'outbound';

/** Every call by weekday and hour (the queue heatmap covers queue calls only). */
export function WeekHeatmap({ weekHour }: { weekHour: WeekHourMatrices | null }) {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<HeatView>('all');
  if (!weekHour) return null;
  const cell = (m: number[][], d: number, h: number) => m[d]?.[h] ?? 0;
  const build = (f: (d: number, h: number) => number) => Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => f(d, h)));
  const matrix = {
    all: build((d, h) => cell(weekHour.inbound, d, h) + cell(weekHour.outbound, d, h) + cell(weekHour.internal, d, h)),
    inbound: weekHour.inbound,
    unanswered: build((d, h) => cell(weekHour.inbound, d, h) - cell(weekHour.inbound_answered, d, h)),
    outbound: weekHour.outbound,
  }[view];
  // Monday first, in the reader's language (2024-01-01 was a Monday).
  const days = Array.from({ length: 7 }, (_, d) => new Date(2024, 0, 1 + d).toLocaleDateString(i18n.language, { weekday: 'short' }));
  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);
  const unanswered = build((d, h) => cell(weekHour.inbound, d, h) - cell(weekHour.inbound_answered, d, h));
  const opt = (v: HeatView, label: string) => (
    <button key={v} type="button" className={`btn btn-sm${view === v ? ' is-selected' : ''}`} aria-pressed={view === v} onClick={() => setView(v)}>{label}</button>
  );
  return (
    <div className="u-col u-gap-3">
      <div className="ui-segmented an-heat-switch" role="group" aria-label={t('analytics.overview.viewHeatmap', 'Week heatmap')}>
        {opt('all', t('analytics.overview.heatAll', 'All calls'))}
        {opt('inbound', t('direction.inbound', 'Inbound'))}
        {opt('unanswered', t('analytics.overview.heatUnanswered', 'Unanswered'))}
        {opt('outbound', t('direction.outbound', 'Outbound'))}
      </div>
      <Heatmap
        data={{ matrix, abandoned_matrix: unanswered, labels: { days, hours } }}
        cellTip={(day, hour, count, missed) => t('analytics.overview.heatCell', { day, hour, count, missed, defaultValue: '{{day}} {{hour}}: {{count}} calls ({{missed}} inbound unanswered)' })}
      />
    </div>
  );
}

/** Calls by result, in the shared status order; a bar opens the drilldown on that result. */
export function StatusMixCard({ dateRange, description }: { dateRange: DateRange; description: string }) {
  const { t } = useTranslation();
  const openCalls = useOpenCalls();
  const { data, loading, error } = useCallMix(dateRange);
  const rows = (Array.isArray(data?.statuses) ? data.statuses : []).map((s) => ({ ...s, label: callStatusLabel(t, s.status), color: callStatusColor(s.status) }));
  const grand = rows.reduce((n, r) => n + r.total, 0);
  const label = t('analytics.overview.statusMix', 'Call results');
  return (
    <Card icon={ListChecks} description={description}
          title={<Title label={label} tipKey="analytics.tip.overview.statusMix"
                        tip="Every call in the period by how it ended, the same results Call History shows. A bar opens those calls." />}>
      {loading && !data ? null : error || rows.length === 0 ? (
        <p className="u-text-sm u-fg-muted">{t('analytics.empty', 'No data for this period')}</p>
      ) : (
        <ChartOrTable
          id="overview.statusMix"
          label={label}
          rows={rows}
          rowKey={(r) => r.status}
          columns={seriesColumns<(typeof rows)[number]>({ key: 'label', header: t('common.status', 'Status') }, [
            { key: 'total', header: t('analytics.overview.calls', 'Calls'), value: (r) => r.total },
            { key: 'share', header: t('analytics.overview.share', 'Share'), value: (r) => (grand ? (r.total / grand) * 100 : null), format: (v) => `${v.toFixed(0)}%` },
          ])}
          chart={
            <div className="an-chart-wrap" dir="ltr">
              <ResponsiveContainer width="100%" height={Math.max(160, rows.length * 30 + 24)}>
                <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, bottom: 0, left: 8 }}>
                  <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="label" tick={axisTick} width={130} axisLine={false} tickLine={false} />
                  <ChartTooltip cursor={{ fill: 'var(--bg-tertiary)' }} formatter={(v) => [Number(v).toLocaleString(), t('analytics.overview.calls', 'Calls')]} />
                  <Bar dataKey="total" radius={[0, 4, 4, 0]} barSize={16} cursor={openCalls ? 'pointer' : undefined}
                       onClick={(d: { status?: string }) => { if (openCalls && d?.status) openCalls({ status: d.status }); }}>
                    {rows.map((r) => <Cell key={r.status} fill={r.color} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          }
        />
      )}
    </Card>
  );
}

const PARTIES = ['agent', 'customer', 'system', 'unknown'] as const;
const PARTY_COLOR: Record<(typeof PARTIES)[number], string> = {
  agent: 'var(--chart-outbound)',
  customer: 'var(--chart-inbound)',
  system: 'var(--accent-warning)',
  unknown: 'var(--text-muted)',
};

/** Who ended the answered customer calls, inbound and outbound. */
export function WhoEndedCard({ dateRange, description }: { dateRange: DateRange; description: string }) {
  const { t } = useTranslation();
  const { data, loading, error } = useCallMix(dateRange);
  const partyLabel = (p: (typeof PARTIES)[number]) => t(`analytics.endedBy.${p}`, { agent: 'Agent', customer: 'Customer', system: 'System', unknown: 'Not recorded' }[p]);
  const row = (side: 'inbound' | 'outbound', counts: EndedByCounts) => {
    const total = PARTIES.reduce((n, p) => n + counts[p], 0);
    const pct = (n: number) => (total ? `${((n / total) * 100).toFixed(0)}%` : '—');
    const dirLabel = side === 'inbound' ? t('direction.inbound', 'Inbound') : t('direction.outbound', 'Outbound');
    return (
      <div key={side} className="u-col u-gap-1h">
        <div className="u-row u-between u-text-sm">
          <span className="u-semibold">{dirLabel}</span>
          <span className="u-fg-muted">{t('analytics.overview.answeredCalls', { count: total, defaultValue: '{{count}} answered calls' })}</span>
        </div>
        <SegmentedBar
          label={dirLabel}
          segments={PARTIES.map((p) => ({ key: p, value: counts[p], color: PARTY_COLOR[p], label: `${partyLabel(p)}: ${counts[p].toLocaleString()} (${pct(counts[p])})` }))}
        />
        <ul className="an-ended-legend u-text-xs u-fg-muted">
          {PARTIES.filter((p) => counts[p] > 0).map((p) => (
            <li key={p}>
              <span className="an-ended-swatch" style={{ '--swatch': PARTY_COLOR[p] } as React.CSSProperties} />
              {partyLabel(p)} <strong>{pct(counts[p])}</strong>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <Card icon={PhoneOff} description={description}
          title={<Title label={t('analytics.overview.whoEnded', 'Who ended the call')} tipKey="analytics.tip.overview.whoEnded"
                        tip="Answered customer calls by who hung up: the agent, the customer, or the system (a transfer, a timeout). Not recorded when the call's hang-up records do not say." />}>
      {loading && !data ? null : error || !data?.ended_by ? (
        <p className="u-text-sm u-fg-muted">{t('analytics.empty', 'No data for this period')}</p>
      ) : (
        <div className="u-col u-gap-4">
          {row('inbound', data.ended_by.inbound ?? { agent: 0, customer: 0, system: 0, unknown: 0 })}
          {row('outbound', data.ended_by.outbound ?? { agent: 0, customer: 0, system: 0, unknown: 0 })}
        </div>
      )}
    </Card>
  );
}
