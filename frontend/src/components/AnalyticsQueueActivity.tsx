import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, CartesianGrid, Legend, Line, ComposedChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { Clock, History, Layers } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, kpiTip, rangeLabel } from './analyticsUtils';
import { Alert, Badge, Card, Dropdown, EmptyState, Loading, Table, Tooltip, type Column } from './ui';
import { ChartOrTable } from './ChartOrTable';
import { CallsLink, PersonName, ReportExport, useReport } from './reportKit';
import { TALKED } from '../lib/callExplore';

interface IntervalRow {
  interval: string; offered: number; answered: number; abandoned: number; missed: number;
  answer_pct: number | null; sla_pct: number | null; avg_wait_secs: number | null; avg_talk_secs: number | null; max_waiting: number;
}
interface HistoryRow {
  extension: string; name: string; event: 'queue_login' | 'pause' | 'wrap_up' | 'dnd'; reason: string | null;
  started_at: string; ended_at: string | null; duration_secs: number | null; source: string;
}

const tooltipStyle = { background: 'var(--bg-card)', border: '1px solid var(--border-accent)', borderRadius: 'var(--radius-md)', fontSize: 'var(--text-xs)' };
const axisTick = { fontSize: 11, fill: 'var(--text-muted)' };

/**
 * Analytics -> Queues, below the queue figures: the day in 30-minute intervals (offered,
 * answered, abandoned, SLA, waits and the most callers waiting at once) for one queue or
 * all, and the queue login / pause history behind the staffing.
 */
export function AnalyticsQueueActivity({ dateRange, queues }: { dateRange: DateRange; queues: { value: string; label: string }[] }) {
  const { t } = useTranslation();
  const [queue, setQueue] = useState('');
  const { data, loading, error } = useReport<{ intervals: IntervalRow[]; history: HistoryRow[] }>('intervals', dateRange, { queue: queue || null });
  // The quiet night is left out: from the first to the last interval with calls.
  const all = data?.intervals ?? [];
  const first = all.findIndex((x) => x.offered > 0);
  const last = all.length - 1 - [...all].reverse().findIndex((x) => x.offered > 0);
  const rows = first < 0 ? [] : all.slice(first, last + 1);
  const win = (iv: string) => {
    const [h, m] = iv.split(':').map(Number);
    const end = m === 30 ? `${String(h + 1).padStart(2, '0')}:00` : `${String(h).padStart(2, '0')}:30`;
    return { todFrom: iv, todTo: end === '24:00' ? '00:00' : end };
  };
  const cols: Column<IntervalRow>[] = [
    { key: 'iv', header: t('analytics.intervals.interval', 'Interval'), primary: true, cell: (r) => `${r.interval} – ${win(r.interval).todTo}` },
    { key: 'offered', header: t('analytics.intervals.offered', 'Offered'), align: 'end', cell: (r) => <CallsLink value={r.offered} filter={{ app: 'queue', ...(queue ? { queue } : {}), ...win(r.interval) }} dateRange={dateRange} /> },
    { key: 'answered', header: t('metrics.answered', 'Answered'), align: 'end', cell: (r) => <CallsLink value={r.answered} filter={{ app: 'queue', status: TALKED, ...(queue ? { queue } : {}), ...win(r.interval) }} dateRange={dateRange} /> },
    { key: 'abandoned', header: t('metrics.abandoned', 'Abandoned'), align: 'end', cell: (r) => <CallsLink className={r.abandoned ? 'u-fg-danger' : undefined} value={r.abandoned} filter={{ status: 'ABANDONED', ...(queue ? { queue } : {}), ...win(r.interval) }} dateRange={dateRange} /> },
    { key: 'sla', header: t('analytics.people.sla', 'SLA %'), align: 'end', cell: (r) => fmtPct(r.sla_pct) },
    { key: 'wait', header: t('analytics.dist.avgWait', 'Avg wait'), align: 'end', cell: (r) => fmtSecs(r.avg_wait_secs) },
    { key: 'talk', header: t('analytics.dist.avgTalk', 'Avg talk'), align: 'end', hideOnMobile: true, cell: (r) => fmtSecs(r.avg_talk_secs) },
    { key: 'waiting', header: t('analytics.dist.maxWaiting', 'Most waiting'), align: 'end', cell: (r) => r.max_waiting || '—' },
  ];
  const eventLabel = (e: HistoryRow['event']) => ({
    queue_login: t('analytics.intervals.queueLogin', 'Queue login'), pause: t('analytics.intervals.pause', 'Pause'),
    wrap_up: t('analytics.activity.wrap', 'Wrap-up'), dnd: t('analytics.activity.dnd', 'DND'),
  }[e]);
  const histCols: Column<HistoryRow>[] = [
    { key: 'person', header: t('analytics.people.person', 'Person'), primary: true, cell: (h) => <PersonName ext={h.extension} name={h.name} /> },
    { key: 'event', header: t('analytics.intervals.event', 'Event'), cell: (h) => <Badge tone={h.event === 'queue_login' ? 'info' : h.event === 'pause' ? 'warning' : 'neutral'}>{eventLabel(h.event)}</Badge> },
    { key: 'reason', header: t('analytics.activity.reason', 'Reason'), cell: (h) => h.reason ?? '—' },
    { key: 'start', header: t('analytics.intervals.start', 'Start'), cell: (h) => new Date(h.started_at).toLocaleString() },
    { key: 'end', header: t('analytics.intervals.end', 'End'), cell: (h) => (h.ended_at ? new Date(h.ended_at).toLocaleString() : t('analytics.activity.stillIn', 'Still in')) },
    { key: 'dur', header: t('fields.duration', 'Duration'), align: 'end', cell: (h) => fmtSecs(h.duration_secs ?? (h.ended_at ? null : Math.round((Date.now() - new Date(h.started_at).getTime()) / 1000))) },
  ];
  const title = t('analytics.intervals.title', 'Queue intervals');

  return (
    <>
      <Card
        icon={Clock}
        title={
          <span className="u-inline-row u-gap-1h">
            {title}
            <Tooltip {...kpiTip(t, 'analytics.tip.intervals', title, undefined, {
              text: 'Queue calls by the half hour they entered the queue, over the whole period. SLA % leaves short abandons out; Most waiting is the most callers in the queue at the same moment.',
            })} />
          </span>
        }
        description={rangeLabel(dateRange)}
        actions={
          <div className="u-row u-gap-2">
            <Dropdown value={queue} onChange={setQueue} size="sm" icon={Layers} ariaLabel={t('fields.queue', 'Queue')}
                      options={[{ value: '', label: t('analytics.drilldown.allQueues', 'All queues') }, ...queues]} />
            <ReportExport report="intervals" dateRange={dateRange} params={{ queue: queue || null }} />
          </div>
        }
      >
        {loading && !data ? <Loading size="sm" label={t('analytics.loading')} /> : error ? <Alert>{t('analytics.error')}</Alert>
          : rows.length === 0 ? <EmptyState size="sm" icon={Clock} title={t('analytics.empty', 'No data for this period')} /> : (
          <ChartOrTable
            id="queues.intervals"
            label={title}
            chart={
              <div className="an-chart-wrap" dir="ltr">
                <ResponsiveContainer width="100%" height={260}>
                  <ComposedChart data={rows}>
                    <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="interval" tick={axisTick} axisLine={false} tickLine={false} />
                    <YAxis yAxisId="calls" tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} width={32} />
                    <YAxis yAxisId="pct" orientation="right" domain={[0, 100]} tick={axisTick} axisLine={false} tickLine={false} width={36} tickFormatter={(v) => `${v}%`} />
                    <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar yAxisId="calls" dataKey="answered" stackId="q" name={t('metrics.answered', 'Answered')} fill="var(--chart-inbound)" />
                    <Bar yAxisId="calls" dataKey="abandoned" stackId="q" name={t('metrics.abandoned', 'Abandoned')} fill="var(--accent-danger)" />
                    <Bar yAxisId="calls" dataKey="missed" stackId="q" name={t('metrics.missed', 'Missed')} fill="var(--accent-amber)" radius={[3, 3, 0, 0]} />
                    <Line yAxisId="pct" dataKey="sla_pct" name={t('analytics.people.sla', 'SLA %')} stroke="var(--accent-success)" dot={false} strokeWidth={2} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            }
            rows={rows}
            rowKey={(r) => r.interval}
            columns={cols}
          />
        )}
      </Card>
      <Card icon={History} title={t('analytics.intervals.history', 'Queue login and pause history')} description={rangeLabel(dateRange)}>
        {loading && !data ? <Loading size="sm" label={t('analytics.loading')} /> : (
          <Table caption={t('analytics.intervals.history', 'Queue login and pause history')} framed density="compact" stickyHeader
                 rows={data?.history ?? []} rowKey={(h) => `${h.extension}-${h.event}-${h.started_at}`} columns={histCols}
                 empty={<EmptyState size="sm" icon={History} title={t('analytics.intervals.noHistory', 'No queue logins or pauses in this period')} />} />
        )}
      </Card>
    </>
  );
}
