import { ChartOrTable, seriesColumns } from './ChartOrTable';
import { Fragment, useState } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { useLayout } from '../lib/analyticsLayout';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip as ChartTooltip, CartesianGrid, Legend, ResponsiveContainer,
} from 'recharts';
import {
  BarChart3, Gauge, Headset, Hourglass, PhoneCall, PhoneMissed, PhoneOff, RefreshCcw, SlidersHorizontal, Undo2,
} from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import type { DidVolume, ExecutiveKPIResponse, HourVolume, VolumeTrendPoint, WeekHourMatrices } from '../types';
import { StatusMixCard, WeekHeatmap, WhoEndedCard } from './OverviewCallSections';

type TrafficView = 'volume' | 'outcomes' | 'hourly' | 'heatmap' | 'did';
import {
  fmtSecs, fmtPct, buildDateParams, analyticsGet, useAnalyticsFetch, useCountInternal, kpiTip, metricTips, rangeLabel,
  slaVerdict, abandonVerdict, fcrVerdict, perPersonRateVerdict,
} from './analyticsUtils';
import { Alert, Card, EmptyState, Tooltip } from './ui';
import { StatCard, StatRow, VERDICT_TONE, type StatCardProps } from './FigureCards';
import { DirectionCards, SummaryStats, figuresFromKpis } from './DirectionCards';
import { useOpenCalls, type CallFilter } from '../lib/callExplore';
import { AnalyticsExportButton } from './AnalyticsExport';

function delta(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  return parseFloat((a - b).toFixed(1));
}

interface Props { dateRange: DateRange }

/**
 * Analytics → Overview: the chosen range, top to bottom.
 *
 *   1. four headline figures, each against the previous period of the same length;
 *   2. inbound and outbound cards: each direction's total and its quality figures;
 *   3. queue service: the queue's own quality figures, together, and the abandoned
 *      callers an agent rang back;
 *   4. charts: calls by direction per day, inbound outcomes per day, calls by hour of day.
 *
 * Every chart has one axis: a rate and a count never share a plot.
 */
export function AnalyticsOverview({ dateRange }: Props) {
  const { t } = useTranslation();
  const countInternal = useCountInternal();
  const layout = useLayout('overview');
  const [trafficView, setTrafficViewState] = useState<TrafficView>(() => {
    try { return (localStorage.getItem('opdesk.overview.traffic') as TrafficView) || 'volume'; } catch { return 'volume'; }
  });
  const setTrafficView = (v: TrafficView) => {
    setTrafficViewState(v);
    try { localStorage.setItem('opdesk.overview.traffic', v); } catch { /* this screen only */ }
  };
  const openCalls = useOpenCalls();
  // A phone cannot spare 180px for the DID labels beside their bars.
  const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches;
  const { data, loading, error } = useAnalyticsFetch(
    async () => {
      const params = buildDateParams(dateRange.from, dateRange.to);
      const [kpis, trendResp] = await Promise.all([
        analyticsGet<ExecutiveKPIResponse>(`/api/analytics/overview?${params}`),
        analyticsGet<{ trend: VolumeTrendPoint[]; hourly?: HourVolume[]; by_did?: DidVolume[]; week_hour?: WeekHourMatrices }>(`/api/analytics/trend?${params}`),
      ]);
      return { kpis, trend: trendResp.trend || [], hourly: trendResp.hourly || [], byDid: trendResp.by_did || [], weekHour: trendResp.week_hour ?? null };
    },
    [dateRange],
  );
  const kpis = data?.kpis ?? null;
  const trend = data?.trend ?? [];
  const hourly = data?.hourly ?? [];
  const byDid = data?.byDid ?? [];

  if (loading) {
    return (
      <div className="an-loading">
        <div className="an-spinner" />
        {t('analytics.loading')}
      </div>
    );
  }

  if (error || !kpis) {
    return <Alert>{t('analytics.error')}</Alert>;
  }

  const cur = kpis.current;
  // Null past 31 days: a wide range is a picture of a period, with no deltas.
  const prev = kpis.prev_period;
  const cfg = kpis.settings;

  // The headline row and the Inbound / Outbound cards are the Dashboard's own components,
  // fed this range and the one before it.
  const figures = figuresFromKpis(cur);
  const previous = prev ? figuresFromKpis(prev) : null;

  // ── Tips. OpDesk's own formulas, so they carry their own English. ───────────
  const tips = {
    ...metricTips(t),
    shortAbandon: kpiTip(t, 'analytics.tip.kpi.shortAbandonShare', t('analytics.kpi.shortAbandon'), undefined,
      { text: 'Inbound callers who hung up within the short-abandon threshold — usually misdials.', formula: 'quick hang-ups ÷ offered' }),
    recovered: kpiTip(t, 'analytics.tip.kpi.recovered', t('analytics.kpi.recovered', 'Recovered callers'),
      { hours: cfg?.callback_window_hours ?? 24 },
      { text: 'Callers who gave up waiting in a queue and whom an agent rang back within {{hours}} hours. Counted in people: three abandons and one call back is one caller recovered.',
        formula: 'callers rung back ÷ callers who abandoned' }),
    netAbandon: kpiTip(t, 'analytics.tip.kpi.netAbandon', t('analytics.kpi.netAbandon', 'Net abandon rate'), undefined,
      { text: 'The abandon rate with the calls of the callers we rang back taken out. The abandon rate itself still counts them.',
        formula: '(abandoned − abandoned calls of recovered callers) ÷ offered' }),
  };

  const period = rangeLabel(dateRange);

  // ── 3. Queue service: how the queue treated the people who waited in it ─────
  const queueService: StatCardProps[] = [
    {
      icon: <Gauge size={16} />,
      label: t('metrics.sla'),
      value: fmtPct(cur.sla_pct),
      tip: tips.sla,
      desc: t('analytics.kpi.slaDesc'),
      delta: delta(cur.sla_pct, prev?.sla_pct),
      good: 'up',
      tone: VERDICT_TONE[slaVerdict(cur.sla_pct)],
    },
    {
      icon: <PhoneMissed size={16} />,
      label: t('metrics.abandonRate'),
      value: fmtPct(cur.abandonment_rate),
      tip: tips.abandonRate,
      desc: t('analytics.kpi.abandonmentDesc'),
      delta: delta(cur.abandonment_rate, prev?.abandonment_rate),
      good: 'down',
      tone: VERDICT_TONE[abandonVerdict(cur.abandonment_rate)],
      onClick: openCalls ? () => openCalls({ direction: 'IN', status: 'ABANDONED' }) : undefined,
    },
    {
      icon: <PhoneOff size={16} />,
      label: t('analytics.kpi.shortAbandon'),
      value: fmtPct(cur.short_abandon_rate),
      tip: tips.shortAbandon,
      desc: t('analytics.kpi.shortAbandonDesc'),
      delta: delta(cur.short_abandon_rate, prev?.short_abandon_rate),
      good: 'down',
      tone: VERDICT_TONE[abandonVerdict(cur.short_abandon_rate)],
      onClick: openCalls ? () => openCalls({ direction: 'IN', status: 'ABANDONED' }) : undefined,
    },
    {
      icon: <Hourglass size={16} />,
      label: t('metrics.avgWait'),
      value: fmtSecs(cur.avg_wait_secs),
      tip: tips.avgWait,
      desc: t('analytics.kpi.avgWaitDesc'),
      delta: delta(cur.avg_wait_secs, prev?.avg_wait_secs),
      good: 'down',
    },
    {
      icon: <RefreshCcw size={16} />,
      label: t('metrics.fcr'),
      value: fmtPct(cur.fcr_pct),
      tip: tips.fcr,
      // The population behind the figure, and a mark while its window is still open.
      desc: cur.fcr_callers
        ? [
          t('analytics.kpi.fcrCallers', '{{repeat}} of {{callers}} callers came back', {
            repeat: (cur.fcr_repeat_callers ?? 0).toLocaleString(), callers: cur.fcr_callers.toLocaleString(),
          }),
          cur.fcr_provisional ? t('analytics.kpi.provisional', 'provisional') : '',
        ].filter(Boolean).join(' · ')
        : t('analytics.kpi.fcrDesc'),
      delta: delta(cur.fcr_pct, prev?.fcr_pct),
      good: 'up',
      tone: VERDICT_TONE[fcrVerdict(cur.fcr_pct)],
    },
  ];

  // ── 3b. Recovery: the abandoned callers an agent went back and got ──────────
  const recovery: StatCardProps[] = cur.abandoned_callers === undefined ? [] : [
    {
      icon: <Undo2 size={16} />,
      label: t('analytics.kpi.recovered', 'Recovered callers'),
      value: fmtPct(cur.recovery_rate ?? null),
      tip: tips.recovered,
      desc: t('analytics.kpi.recoveredOf', '{{recovered}} of {{abandoned}} callers who gave up', {
        recovered: (cur.recovered_callers ?? 0).toLocaleString(), abandoned: cur.abandoned_callers.toLocaleString(),
      }),
      delta: delta(cur.recovery_rate, prev?.recovery_rate),
      good: 'up',
      tone: VERDICT_TONE[perPersonRateVerdict(cur.recovery_rate)],
    },
    {
      icon: <PhoneCall size={16} />,
      label: t('analytics.kpi.netAbandon', 'Net abandon rate'),
      value: fmtPct(cur.net_abandonment_rate ?? null),
      tip: tips.netAbandon,
      desc: t('metrics.abandonRateOf', { rate: fmtPct(cur.abandonment_rate) }),
      delta: delta(cur.net_abandonment_rate, prev?.net_abandonment_rate),
      good: 'down',
      tone: VERDICT_TONE[abandonVerdict(cur.net_abandonment_rate)],
    },
  ];

  // ── 4. Charts ───────────────────────────────────────────────────────────────
  const inbound = t('direction.inbound', 'Inbound');
  const outbound = t('direction.outbound', 'Outbound');
  const internal = t('direction.internal', 'Internal');
  const byDay = trend.map((p) => ({
    day: p.date,
    date: p.date.slice(5),
    inbound: p.total_calls,
    outbound: p.outbound_total ?? 0,
    internal: p.internal_total ?? 0,
    answered: p.answered_calls,
    abandoned: p.abandoned_calls,
  }));
  const daily = byDay.length > 1;           // one day has no trend to draw
  // A day's bar opens that day's calls (of the chart's kind).
  const dayClick = (filter: CallFilter) => openCalls
    ? (e: { activePayload?: Array<{ payload?: { day?: string } }> } | null) => {
      const day = e?.activePayload?.[0]?.payload?.day;
      if (day) openCalls({ ...filter, from: day, to: day });
    }
    : undefined;
  const byHour = hourly.map((h) => ({ ...h, label: `${String(h.hour).padStart(2, '0')}:00` }));
  const hasHours = byHour.some((h) => h.inbound + h.outbound + h.internal > 0);
  // Inbound calls per number dialled; the route's name where the PBX gives one.
  const didRows = byDid.map((d) => ({
    ...d,
    label: d.name ? `${d.name} (${d.did})` : d.did,
    unanswered: d.calls - d.answered,
  }));

  const tooltipStyle = {
    background: 'var(--bg-card)',
    border: '1px solid var(--border-accent)',
    borderRadius: 'var(--radius-md)',
    fontSize: 'var(--text-xs)',
    boxShadow: 'var(--shadow-lg)',
  };
  const axisTick = { fontSize: 11, fill: 'var(--text-muted)' };
  // Stacked segments sit on a 2px surface gap, and only the top segment rounds its end.
  const seg = { stroke: 'var(--bg-card)', strokeWidth: 2 } as const;
  const top: [number, number, number, number] = [4, 4, 0, 0];

  const chartTitle = (label: string, tip: ReturnType<typeof kpiTip>) => (
    <span className="u-inline-row u-gap-1h">
      {label}
      <Tooltip {...tip} />
    </span>
  );

  // Traffic & Patterns: one card, one view at a time (the pick is remembered in this browser).
  const weekHour = data?.weekHour ?? null;
  const trafficViews: { value: TrafficView; label: string }[] = [
    ...(daily ? [{ value: 'volume' as const, label: t('analytics.overview.viewVolume', 'Volume') }] : []),
    ...(daily ? [{ value: 'outcomes' as const, label: t('analytics.overview.inboundOutcomes', 'Inbound outcomes') }] : []),
    ...(hasHours ? [{ value: 'hourly' as const, label: t('analytics.overview.viewHours', 'Busiest hours') }] : []),
    ...(weekHour && hasHours ? [{ value: 'heatmap' as const, label: t('analytics.overview.viewHeatmap', 'Week heatmap') }] : []),
    ...(didRows.length ? [{ value: 'did' as const, label: t('analytics.overview.viewDid', 'By DID') }] : []),
  ];
  const traffic: TrafficView | null = trafficViews.some((v) => v.value === trafficView) ? trafficView : (trafficViews[0]?.value ?? null);

  // The sections in the order this person's layout gives; a hidden one is skipped.
  const sections: Record<string, React.ReactNode> = {
    summary: (
      <>
      <SummaryStats figures={figures} previous={previous} />
      </>
    ),
    directions: (
      <>
      <DirectionCards figures={figures} previous={previous} periodLabel={period} />
      </>
    ),
    queueService: (
      <>
      <Card icon={Headset}
            title={chartTitle(t('analytics.overview.queueService', 'Queue service'),
              kpiTip(t, 'analytics.tip.overview.queueService', t('analytics.overview.queueService', 'Queue service'), undefined,
                { text: 'How the queues treated the people who waited in them: how fast they were answered, how many gave up, and whether they had to call again.' }))}>
        <StatRow>{[...queueService, ...recovery].map((c) => <StatCard key={c.label} {...c} />)}</StatRow>
      </Card>
      </>
    ),
    traffic: (
      <Card icon={BarChart3}
            title={chartTitle(t('analytics.overview.traffic', 'Traffic & Patterns'),
              kpiTip(t, 'analytics.tip.overview.traffic', t('analytics.overview.traffic', 'Traffic & Patterns'), undefined,
                { text: 'The period\'s calls over time and through the week: volume per day, how inbound calls ended, the busiest hours, a weekday by hour heatmap, and the lines (DIDs) they came in on.' }))}
            description={period}
            actions={trafficViews.length > 1 ? (
              <div className="ui-segmented an-traffic-switch" role="group" aria-label={t('analytics.overview.traffic', 'Traffic & Patterns')}>
                {trafficViews.map((v) => (
                  <button key={v.value} type="button" className={`btn btn-sm${traffic === v.value ? ' is-selected' : ''}`}
                          aria-pressed={traffic === v.value} onClick={() => setTrafficView(v.value)}>{v.label}</button>
                ))}
              </div>
            ) : undefined}>
        {traffic === 'volume' && <ChartOrTable
              id="overview.byDirection"
              label={t('analytics.overview.byDirection', 'Calls by direction')}
              chart={<div className="an-chart-wrap" dir="ltr">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={byDay} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} onClick={dayClick({})} className={openCalls ? 'an-chart-clickable' : undefined}>
                  <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tick={axisTick} axisLine={false} tickLine={false} />
                  <YAxis tick={axisTick} width={40} axisLine={false} tickLine={false} allowDecimals={false} />
                  <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} />
                  <Legend wrapperStyle={{ fontSize: 'var(--text-xs)', paddingTop: 8 }} iconType="circle" iconSize={8} />
                  <Bar dataKey="inbound" name={inbound} stackId="d" fill="var(--chart-inbound)" {...seg} />
                  <Bar dataKey="outbound" name={outbound} stackId="d" fill="var(--chart-outbound)" radius={countInternal ? undefined : top} {...seg} />
                  {countInternal && <Bar dataKey="internal" name={internal} stackId="d" fill="var(--text-muted)" radius={top} {...seg} />}
                </BarChart>
              </ResponsiveContainer>
            </div>}
              rows={byDay}
              rowKey={(r) => String(r.date)}
              columns={seriesColumns<(typeof byDay)[number]>({ key: 'date', header: t('fields.date', 'Date') }, [{ key: 'inbound', header: inbound, value: (r) => r.inbound }, { key: 'outbound', header: outbound, value: (r) => r.outbound }, ...(countInternal ? [{ key: 'internal', header: internal, value: (r: (typeof byDay)[number]) => r.internal }] : [])])}
            />}
        {traffic === 'outcomes' && <ChartOrTable
              id="overview.inboundOutcomes"
              label={t('analytics.overview.inboundOutcomes', 'Inbound outcomes')}
              chart={<div className="an-chart-wrap" dir="ltr">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={byDay} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} onClick={dayClick({ direction: 'IN' })} className={openCalls ? 'an-chart-clickable' : undefined}>
                  <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tick={axisTick} axisLine={false} tickLine={false} />
                  <YAxis tick={axisTick} width={40} axisLine={false} tickLine={false} allowDecimals={false} />
                  <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} />
                  <Legend wrapperStyle={{ fontSize: 'var(--text-xs)', paddingTop: 8 }} iconType="circle" iconSize={8} />
                  <Bar dataKey="answered" name={t('metrics.answered')} stackId="o" fill="var(--chart-inbound)" {...seg} />
                  <Bar dataKey="abandoned" name={t('analytics.kpi.unansweredCalls', 'Unanswered')} stackId="o" fill="var(--accent-danger)" radius={top} {...seg} />
                </BarChart>
              </ResponsiveContainer>
            </div>}
              rows={byDay}
              rowKey={(r) => String(r.date)}
              columns={seriesColumns<(typeof byDay)[number]>({ key: 'date', header: t('fields.date', 'Date') }, [{ key: 'answered', header: t('metrics.answered'), value: (r) => r.answered }, { key: 'abandoned', header: t('analytics.kpi.unansweredCalls', 'Unanswered'), value: (r) => r.abandoned }])}
            />}
        {traffic === 'hourly' && <ChartOrTable
              id="overview.byHour"
              label={t('analytics.overview.byHour', 'Calls by hour of day')}
              chart={<div className="an-chart-wrap" dir="ltr">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={byHour} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={axisTick} axisLine={false} tickLine={false} interval={2} />
                <YAxis tick={axisTick} width={40} axisLine={false} tickLine={false} allowDecimals={false} />
                <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} />
                <Legend wrapperStyle={{ fontSize: 'var(--text-xs)', paddingTop: 8 }} iconType="circle" iconSize={8} />
                <Bar dataKey="inbound" name={inbound} stackId="h" fill="var(--chart-inbound)" {...seg} />
                <Bar dataKey="outbound" name={outbound} stackId="h" fill="var(--chart-outbound)" radius={countInternal ? undefined : top} {...seg} />
                {countInternal && <Bar dataKey="internal" name={internal} stackId="h" fill="var(--text-muted)" radius={top} {...seg} />}
              </BarChart>
            </ResponsiveContainer>
          </div>}
              rows={byHour}
              rowKey={(r) => String(r.label)}
              columns={seriesColumns<(typeof byHour)[number]>({ key: 'label', header: t('fields.hour', 'Hour') }, [{ key: 'inbound', header: inbound, value: (r) => r.inbound }, { key: 'outbound', header: outbound, value: (r) => r.outbound }, ...(countInternal ? [{ key: 'internal', header: internal, value: (r: (typeof byHour)[number]) => r.internal }] : [])])}
            />}
        {traffic === 'heatmap' && <WeekHeatmap weekHour={weekHour} />}
        {traffic === 'did' && <ChartOrTable
            id="overview.byDid"
            label={t('analytics.overview.byDid', 'Inbound calls by DID')}
            chart={
              <div className="an-chart-wrap" dir="ltr">
                <ResponsiveContainer width="100%" height={Math.max(120, 32 + didRows.length * 32)}>
                  <BarChart data={didRows} layout="vertical" margin={{ top: 4, right: 24, bottom: 0, left: 8 }}>
                    <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} />
                    <YAxis type="category" dataKey="label" tick={axisTick} width={narrow ? 110 : 180} axisLine={false} tickLine={false} />
                    <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} />
                    <Legend wrapperStyle={{ fontSize: 'var(--text-xs)', paddingTop: 8 }} iconType="circle" iconSize={8} />
                    <Bar dataKey="answered" name={t('metrics.answered')} stackId="did" fill="var(--chart-inbound)" barSize={16} />
                    <Bar dataKey="unanswered" name={t('analytics.kpi.unansweredCalls', 'Unanswered')} stackId="did" fill="var(--accent-danger)" radius={[0, 4, 4, 0]} barSize={16} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            }
            rows={didRows}
            rowKey={(r) => r.did}
            columns={seriesColumns<(typeof didRows)[number]>({ key: 'label', header: t('analytics.overview.did', 'DID') }, [
              { key: 'calls', header: t('analytics.queues.total'), value: (r) => r.calls },
              { key: 'answered', header: t('metrics.answered'), value: (r) => r.answered },
              { key: 'unanswered', header: t('analytics.kpi.unansweredCalls', 'Unanswered'), value: (r) => r.unanswered },
            ])}
          />}
        {!traffic && <p className="u-text-sm u-fg-muted">{t('analytics.empty', 'No data for this period')}</p>}
      </Card>
    ),
    statusMix: <StatusMixCard dateRange={dateRange} description={period} />,
    whoEnded: <WhoEndedCard dateRange={dateRange} description={period} />,
  };

  return (
    <div className="u-col u-gap-4">
      <div className="an-export-row">
        <AnalyticsExportButton report="overview" dateRange={dateRange}
          title={t('analytics.export.overviewTitle', 'The period’s figures as a CSV file')} />
        <AnalyticsExportButton report="trend" dateRange={dateRange}
          label={t('analytics.export.trendCsv', 'Daily CSV')}
          title={t('analytics.export.trendTitle', 'Calls per day as a CSV file')} />
      </div>
      {layout.order.map((id) => <Fragment key={id}>{sections[id]}</Fragment>)}
      {layout.order.length === 0 && (
        <EmptyState icon={SlidersHorizontal} title={t('analytics.layout.allHidden', 'Everything on this page is hidden')}
                    description={t('analytics.layout.allHiddenHint', 'Use Customize, above, to show sections again.')} />
      )}
    </div>
  );
}
