import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis,
} from 'recharts';
import { BarChart3, Clock, Hourglass, PhoneOff, Signpost, Timer } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, kpiTip, rangeLabel } from './analyticsUtils';
import { Alert, Card, Dropdown, EmptyState, Loading, Table, Tooltip, type Column, ButtonGroup } from './ui';
import { ChartOrTable, seriesColumns } from './ChartOrTable';
import { callStatusLabel } from './callStatus';
import { TALKED, useOpenCalls, type CallFilter } from '../lib/callExplore';
import { CallsLink, ReportExport, useReport } from './reportKit';

type By = 'hour' | 'dow' | 'day' | 'week' | 'month' | 'did';

interface DistRow {
  bucket: string;
  /** by = did: the line's name. */
  name?: string | null;
  total_calls: number;
  inbound_calls: number;
  inbound_answered: number;
  abandoned_calls: number;
  missed_calls: number;
  outbound_calls: number;
  outbound_answered: number;
  internal_calls: number;
  talk_secs: number;
  avg_wait_secs: number | null;
  max_wait_secs: number;
  avg_talk_secs: number | null;
  answer_pct: number | null;
  sla_pct: number | null;
  max_waiting: number;
}

interface WaitStep { within_secs: number | null; calls: number; delta: number; pct: number | null }

interface ServiceResponse {
  inbound_calls: number;
  answered_calls: number;
  abandoned_calls: number;
  answered_by_wait: WaitStep[];
  abandoned_by_wait: WaitStep[];
  unanswered_causes: { status: string; calls: number; pct: number | null }[];
  call_length: { from_secs: number; to_secs: number | null; inbound: number; outbound: number; talk_secs: number; pct: number | null }[];
  ended_by: { inbound: Record<string, number>; outbound: Record<string, number> };
  abandon_position: { position: string; calls: number; pct: number | null; avg_wait_secs: number | null; moved_up: number }[] | null;
}

const DOW_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DOW_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const tooltipStyle = { background: 'var(--bg-card)', border: '1px solid var(--border-accent)', borderRadius: 'var(--radius-md)', fontSize: 'var(--text-xs)' };
const axisTick = { fontSize: 11, fill: 'var(--text-muted)' };

/** '1m 30s' style for a wait step's bound. */
function secsLabel(s: number): string {
  return s < 60 ? `${s}s` : s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60}m`;
}

/**
 * Analytics -> Traffic: when the calls come and how fast they are answered.
 *
 *   1. distribution by hour, weekday, day, week or month, inside an optional time-of-day
 *      window (09:00 - 17:00), with the busiest moment (most callers waiting at once);
 *   2. service level: inbound calls answered within each wait, and abandoned after each;
 *   3. why the unanswered calls were not answered, and who ended the answered ones;
 *   4. how long the conversations lasted, and the caller's queue position at abandon.
 *
 * Every bar and count opens its calls.
 */
export function AnalyticsTraffic({ dateRange }: { dateRange: DateRange }) {
  const { t } = useTranslation();
  const open = useOpenCalls();
  const [by, setBy] = useState<By>('hour');
  const [todFrom, setTodFrom] = useState('');
  const [todTo, setTodTo] = useState('');
  // One line (DID) to analyse; '' = every call.
  const [did, setDid] = useState('');
  const windowOn = /^\d{2}:\d{2}$/.test(todFrom) && /^\d{2}:\d{2}$/.test(todTo) && todFrom !== todTo;
  const extra = { by, tod_from: windowOn ? todFrom : null, tod_to: windowOn ? todTo : null, did: did || null };
  const dist = useReport<{ by: By; rows: DistRow[]; dids: { did: string; name: string | null; calls: number }[] }>('distribution', dateRange, extra);
  const service = useReport<ServiceResponse>('service', dateRange, { tod_from: extra.tod_from, tod_to: extra.tod_to, did: extra.did });
  // Every figure below is of the picked line and window, so its calls are too.
  const win: CallFilter = { ...(windowOn ? { todFrom, todTo } : {}), ...(did ? { did } : {}) };
  const dids = dist.data?.dids ?? [];
  const didName = (d: string) => dids.find((x) => x.did === d)?.name ?? null;

  const label = (b: string) => (by === 'dow' ? t(`analytics.dow.${DOW_KEYS[DOW_EN.indexOf(b)]}`, b) : by === 'hour' ? `${b}:00`
    : by === 'did' ? (didName(b) ? `${b} · ${didName(b)}` : b) : b);
  /** The calls of one bucket: an hour or weekday keeps the period; a day, week or month is its own. */
  const bucketFilter = (b: string): CallFilter => {
    if (by === 'did') return { ...win, did: b, direction: 'IN' };
    if (by === 'hour') return { ...win, hour: Number(b) };
    if (by === 'dow') return { ...win, dow: DOW_EN.indexOf(b) };
    if (by === 'day') return { ...win, from: b, to: b };
    if (by === 'week') {
      const [y, m, d] = b.split('-').map(Number);
      const end = new Date(y, m - 1, d + 6);
      const iso = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
      return { ...win, from: b < dateRange.from ? dateRange.from : b, to: iso > dateRange.to ? dateRange.to : iso };
    }
    const [y, m] = b.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    const f = `${b}-01`;
    const tt = `${b}-${String(last).padStart(2, '0')}`;
    return { ...win, from: f < dateRange.from ? dateRange.from : f, to: tt > dateRange.to ? dateRange.to : tt };
  };
  const openBucket = (b: string, f: CallFilter = {}) => open?.({ from: dateRange.from, to: dateRange.to, ...bucketFilter(b), ...f });

  const rows = dist.data?.rows ?? [];
  // The hour chart shows the working part of the day: from the first to the last busy hour.
  const firstBusy = rows.findIndex((r) => r.total_calls > 0);
  const lastBusy = rows.length - 1 - [...rows].reverse().findIndex((r) => r.total_calls > 0);
  const chartRows = by === 'hour' && firstBusy >= 0 ? rows.slice(firstBusy, lastBusy + 1) : rows;
  const totals = rows.reduce((s, r) => ({ total: s.total + r.total_calls, peak: Math.max(s.peak, r.max_waiting) }), { total: 0, peak: 0 });
  const distCols: Column<DistRow>[] = [
    { key: 'bucket', header: t(`analytics.dist.${by}`, by), primary: true, cell: (r) => label(r.bucket) },
    { key: 'total', header: t('analytics.queues.total', 'Total'), align: 'end', cell: (r) => <CallsLink value={r.total_calls} filter={bucketFilter(r.bucket)} dateRange={dateRange} /> },
    { key: 'in', header: t('direction.inbound', 'Inbound'), align: 'end', cell: (r) => <CallsLink value={r.inbound_calls} filter={{ ...bucketFilter(r.bucket), direction: 'IN' }} dateRange={dateRange} /> },
    { key: 'inAns', header: t('metrics.answered', 'Answered'), align: 'end', cell: (r) => <CallsLink value={r.inbound_answered} filter={{ ...bucketFilter(r.bucket), direction: 'IN', status: TALKED }} dateRange={dateRange} /> },
    { key: 'ab', header: t('metrics.abandoned', 'Abandoned'), align: 'end', cell: (r) => <CallsLink value={r.abandoned_calls} filter={{ ...bucketFilter(r.bucket), status: 'ABANDONED' }} dateRange={dateRange} /> },
    { key: 'missed', header: t('metrics.missed', 'Missed'), align: 'end', cell: (r) => r.missed_calls.toLocaleString() },
    { key: 'out', header: t('direction.outbound', 'Outbound'), align: 'end', cell: (r) => <CallsLink value={r.outbound_calls} filter={{ ...bucketFilter(r.bucket), direction: 'OUT' }} dateRange={dateRange} /> },
    { key: 'int', header: t('direction.internal', 'Internal'), align: 'end', hideOnMobile: true, cell: (r) => <CallsLink value={r.internal_calls} filter={{ ...bucketFilter(r.bucket), direction: 'INTERNAL' }} dateRange={dateRange} /> },
    { key: 'ansPct', header: t('analytics.dist.answerPct', 'Answered %'), align: 'end', cell: (r) => fmtPct(r.answer_pct) },
    { key: 'sla', header: t('analytics.people.sla', 'SLA %'), align: 'end', cell: (r) => fmtPct(r.sla_pct) },
    { key: 'wait', header: t('analytics.dist.avgWait', 'Avg wait'), align: 'end', cell: (r) => fmtSecs(r.avg_wait_secs) },
    { key: 'maxWait', header: t('analytics.dist.maxWait', 'Max wait'), align: 'end', hideOnMobile: true, cell: (r) => fmtSecs(r.max_wait_secs) },
    { key: 'talk', header: t('analytics.dist.avgTalk', 'Avg talk'), align: 'end', cell: (r) => fmtSecs(r.avg_talk_secs) },
    { key: 'waiting', header: t('analytics.dist.maxWaiting', 'Most waiting'), align: 'end', cell: (r) => r.max_waiting || '—' },
  ];

  const s = service.data;
  const statusTitle = (k: string) => t(`analytics.endedBy.${k}`, k);

  return (
    <div className="u-col u-gap-4">
      <Card
        icon={BarChart3}
        title={
          <span className="u-inline-row u-gap-1h">
            {t('analytics.dist.title', 'Call distribution')}
            <Tooltip {...kpiTip(t, 'analytics.tip.dist', t('analytics.dist.title', 'Call distribution'), undefined, {
              text: 'Every call of the period counted in its hour, weekday, day, week or month. A time window keeps only the calls that started inside it. Most waiting is the most callers waiting in a queue at the same moment.',
            })} />
          </span>
        }
        description={`${rangeLabel(dateRange)}${did ? ` · ${did}${didName(did) ? ` (${didName(did)})` : ''}` : ''} · ${t('analytics.dist.summary', { defaultValue: '{{total}} calls, at most {{peak}} waiting at once', total: totals.total.toLocaleString(), peak: totals.peak })}`}
        actions={<ReportExport report="distribution" dateRange={dateRange} params={extra} />}
      >
        <div className="u-col u-gap-3">
          <div className="u-row u-gap-3 u-wrap an-dist-controls">
            <ButtonGroup<By>
              value={by}
              onChange={setBy}
              ariaLabel={t('analytics.dist.by', 'Group by')}
              options={(['hour', 'dow', 'day', 'week', 'month', 'did'] as By[]).map((v) => ({ value: v, label: t(`analytics.dist.${v}`, v === 'did' ? 'Line (DID)' : v) }))}
            />
            {dids.length > 0 && (
              <div data-active={did || undefined}>
                <Dropdown
                  value={did}
                  onChange={setDid}
                  icon={Signpost}
                  size="sm"
                  ariaLabel={t('analytics.dist.didPick', 'Line (DID)')}
                  options={[
                    { value: '', label: t('analytics.dist.allDids', 'Every line') },
                    ...dids.map((d) => ({ value: d.did, label: d.name ? `${d.did} · ${d.name}` : d.did, count: d.calls })),
                  ]}
                />
              </div>
            )}
            <div className="u-row u-gap-1h an-tod">
              <Clock size={14} aria-hidden />
              <label className="u-text-sm u-fg-muted" htmlFor="an-tod-from">{t('analytics.dist.window', 'Time window')}</label>
              <input id="an-tod-from" type="time" className="form-input an-tod-input" value={todFrom} onChange={(e) => setTodFrom(e.target.value)} aria-label={t('analytics.dist.from', 'From')} />
              <span aria-hidden className="u-fg-muted">–</span>
              <input type="time" className="form-input an-tod-input" value={todTo} onChange={(e) => setTodTo(e.target.value)} aria-label={t('analytics.dist.to', 'To')} />
              {(todFrom || todTo) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setTodFrom(''); setTodTo(''); }}>{t('common.clear', 'Clear')}</button>}
            </div>
          </div>
          {dist.loading && !dist.data ? <Loading size="sm" label={t('analytics.loading')} /> : dist.error ? <Alert>{t('analytics.error')}</Alert> : (
            <ChartOrTable
              id={`traffic.dist.${by}`}
              label={t('analytics.dist.title', 'Call distribution')}
              chart={
                totals.total === 0 ? <EmptyState size="sm" icon={BarChart3} title={t('analytics.empty', 'No data for this period')} /> : (
                  <div className="an-chart-wrap" dir="ltr">
                    <ResponsiveContainer width="100%" height={by === 'did' ? Math.max(160, 40 + chartRows.length * 34) : 260}>
                      <BarChart data={chartRows} layout={by === 'did' ? 'vertical' : 'horizontal'}
                                onClick={(st) => { const r = st?.activePayload?.[0]?.payload as DistRow | undefined; if (r?.total_calls) openBucket(r.bucket); }}>
                        <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={by === 'did'} horizontal={by !== 'did'} />
                        {by === 'did' ? (
                          <>
                            <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} />
                            <YAxis type="category" dataKey="bucket" tick={axisTick} axisLine={false} tickLine={false} width={190} tickFormatter={label} />
                          </>
                        ) : (
                          <>
                            <XAxis dataKey="bucket" tick={axisTick} axisLine={false} tickLine={false} tickFormatter={label} />
                            <YAxis tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} width={36} />
                          </>
                        )}
                        <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} labelFormatter={(v) => label(String(v))} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Bar dataKey="inbound_answered" stackId="a" name={t('analytics.person.inAnswered', 'Inbound answered')} fill="var(--chart-inbound)" className="an-bar-clickable" />
                        <Bar dataKey="abandoned_calls" stackId="a" name={t('metrics.abandoned', 'Abandoned')} fill="var(--accent-danger)" className="an-bar-clickable" />
                        <Bar dataKey="missed_calls" stackId="a" name={t('metrics.missed', 'Missed')} fill="var(--accent-amber)" className="an-bar-clickable" />
                        <Bar dataKey="outbound_calls" stackId="a" name={t('direction.outbound', 'Outbound')} fill="var(--chart-outbound)" className="an-bar-clickable" />
                        <Bar dataKey="internal_calls" stackId="a" name={t('direction.internal', 'Internal')} fill="var(--chart-internal)" radius={[3, 3, 0, 0]} className="an-bar-clickable" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )
              }
              rows={rows}
              rowKey={(r) => r.bucket}
              columns={distCols}
            />
          )}
        </div>
      </Card>

      {service.loading && !s ? <Loading size="sm" label={t('analytics.loading')} /> : service.error || !s ? <Alert>{t('analytics.error')}</Alert> : (
        <>
          <div className="an-grid-2">
            <Card icon={Timer} title={t('analytics.service.answered', 'Answered by wait')}
                  description={t('analytics.service.answeredDesc', { defaultValue: '{{n}} inbound calls answered', n: s.answered_calls.toLocaleString() })}>
              <WaitTable steps={s.answered_by_wait} empty={s.answered_calls === 0}
                         onOpen={() => open?.({ from: dateRange.from, to: dateRange.to, ...win, direction: 'IN', status: TALKED })} />
            </Card>
            <Card icon={Hourglass} title={t('analytics.service.abandoned', 'Abandoned by wait')}
                  description={t('analytics.service.abandonedDesc', { defaultValue: '{{n}} callers gave up', n: s.abandoned_calls.toLocaleString() })}>
              <WaitTable steps={s.abandoned_by_wait} empty={s.abandoned_calls === 0} danger
                         onOpen={() => open?.({ from: dateRange.from, to: dateRange.to, ...win, status: 'ABANDONED' })} />
            </Card>
          </div>

          <div className="an-grid-2">
            <Card icon={PhoneOff} title={t('analytics.service.causes', 'Why calls were not answered')} description={rangeLabel(dateRange)}>
              <Table
                caption={t('analytics.service.causes', 'Why calls were not answered')}
                framed density="compact" rows={s.unanswered_causes} rowKey={(c) => c.status}
                empty={<EmptyState size="sm" icon={PhoneOff} title={t('analytics.service.noneUnanswered', 'Every inbound call was answered')} />}
                columns={[
                  { key: 'status', header: t('common.status', 'Status'), primary: true, cell: (c) => callStatusLabel(t, c.status) },
                  { key: 'calls', header: t('analytics.service.calls', 'Calls'), align: 'end',
                    cell: (c) => <CallsLink value={c.calls} filter={{ ...win, direction: 'IN', status: c.status }} dateRange={dateRange} /> },
                  { key: 'pct', header: '%', align: 'end', cell: (c) => fmtPct(c.pct) },
                ]}
              />
            </Card>
            <Card icon={PhoneOff} title={t('analytics.overview.whoEnded', 'Who ended the call')} description={rangeLabel(dateRange)}>
              <Table
                caption={t('analytics.overview.whoEnded', 'Who ended the call')}
                framed density="compact"
                rows={[...new Set([...Object.keys(s.ended_by.inbound), ...Object.keys(s.ended_by.outbound)])]}
                rowKey={(k) => k}
                columns={[
                  { key: 'who', header: t('analytics.service.endedBy', 'Ended by'), primary: true, cell: (k) => statusTitle(k) },
                  { key: 'in', header: t('direction.inbound', 'Inbound'), align: 'end', cell: (k) => (s.ended_by.inbound[k] ?? 0).toLocaleString() },
                  { key: 'out', header: t('direction.outbound', 'Outbound'), align: 'end', cell: (k) => (s.ended_by.outbound[k] ?? 0).toLocaleString() },
                ]}
              />
            </Card>
          </div>

          <div className="an-grid-2">
            <Card icon={Clock} title={t('analytics.service.length', 'Call length')} description={t('analytics.service.lengthDesc', 'Answered customer calls by talk time')}>
              <Table
                caption={t('analytics.service.length', 'Call length')}
                framed density="compact" rows={s.call_length} rowKey={(b) => String(b.from_secs)}
                columns={[
                  { key: 'band', header: t('analytics.service.talk', 'Talk time'), primary: true,
                    cell: (b) => (b.to_secs === null ? `${secsLabel(b.from_secs)}+` : `${secsLabel(b.from_secs)} – ${secsLabel(b.to_secs)}`) },
                  { key: 'in', header: t('direction.inbound', 'Inbound'), align: 'end', cell: (b) => b.inbound.toLocaleString() },
                  { key: 'out', header: t('direction.outbound', 'Outbound'), align: 'end', cell: (b) => b.outbound.toLocaleString() },
                  { key: 'pct', header: '%', align: 'end', cell: (b) => fmtPct(b.pct) },
                ]}
              />
            </Card>
            <Card icon={Hourglass} title={t('analytics.service.position', 'Queue position at abandon')}
                  description={s.abandon_position ? t('analytics.service.positionDesc', 'Where in the queue callers were when they hung up') : t('analytics.service.positionNone', 'Not available: the PBX does not write its queue log to the database')}>
              {s.abandon_position ? (
                <Table
                  caption={t('analytics.service.position', 'Queue position at abandon')}
                  framed density="compact" rows={s.abandon_position} rowKey={(p) => p.position}
                  columns={[
                    { key: 'pos', header: t('analytics.service.positionCol', 'Position'), primary: true, cell: (p) => p.position },
                    { key: 'calls', header: t('analytics.service.calls', 'Calls'), align: 'end', cell: (p) => p.calls.toLocaleString() },
                    { key: 'pct', header: '%', align: 'end', cell: (p) => fmtPct(p.pct) },
                    { key: 'wait', header: t('analytics.dist.avgWait', 'Avg wait'), align: 'end', cell: (p) => fmtSecs(p.avg_wait_secs) },
                    { key: 'moved', header: t('analytics.service.movedUp', 'Moved up first'), align: 'end', cell: (p) => p.moved_up.toLocaleString() },
                  ]}
                />
              ) : <EmptyState size="sm" icon={Hourglass} title={t('analytics.service.positionShort', 'No queue log')} />}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

/** "Within 20 s: 140 calls (82 %)": the steps as bars, the figures beside them. */
function WaitTable({ steps, empty, danger, onOpen }: { steps: WaitStep[]; empty: boolean; danger?: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  if (empty) return <EmptyState size="sm" icon={Timer} title={t('analytics.empty', 'No data for this period')} />;
  const data = steps.map((w) => ({ ...w, name: w.within_secs === null ? t('analytics.service.longer', 'Longer') : `≤ ${secsLabel(w.within_secs)}` }));
  return (
    <ChartOrTable
      id={`traffic.wait.${danger ? 'abandoned' : 'answered'}`}
      label={t('analytics.service.answered', 'Answered by wait')}
      chart={
        <div className="an-chart-wrap" dir="ltr">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={data} onClick={onOpen}>
              <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="name" tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} width={36} />
              <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }}
                            formatter={(v, _n, item) => [`${Number(v).toLocaleString()} · ${t('analytics.service.cumulative', { defaultValue: '{{pct}} so far', pct: fmtPct((item?.payload as WaitStep).pct) })}`, t('analytics.service.delta', 'In this step')]} />
              <Bar dataKey="delta" fill={danger ? 'var(--accent-danger)' : 'var(--chart-inbound)'} radius={[3, 3, 0, 0]} className="an-bar-clickable" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      }
      rows={data}
      rowKey={(w) => w.name}
      columns={seriesColumns<(typeof data)[number]>({ key: 'name', header: t('analytics.service.within', 'Within') }, [
        { key: 'calls', header: t('analytics.service.calls', 'Calls'), value: (w) => w.calls },
        { key: 'delta', header: t('analytics.service.delta', 'In this step'), value: (w) => w.delta },
        { key: 'pct', header: '%', value: (w) => w.pct, format: fmtPct },
      ])}
    />
  );
}

