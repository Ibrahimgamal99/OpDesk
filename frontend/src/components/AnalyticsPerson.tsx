import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis,
} from 'recharts';
import {
  Activity, ArrowLeft, ArrowLeftRight, AudioLines, BarChart3, BellOff, Clock, Coffee, Gauge, History, Hourglass, Layers, LayoutDashboard,
  LogIn, LogOut, Percent, Phone, PhoneCall, PhoneMissed, PhoneOff, PhoneOutgoing, Timer, UserCheck,
} from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, rangeLabel } from './analyticsUtils';
import { Alert, Badge, Card, EmptyState, Loading, Table, Tabs, type Column } from './ui';
import { ChartOrTable, seriesColumns } from './ChartOrTable';
import { AgentCallsView } from './AgentCallsModal';
import { AgentTimelineModal } from './AgentTimelineModal';
import { NOT_TALKED, TALKED, useOpenCalls, type CallFilter } from '../lib/callExplore';
import { StatCard, StatRow } from './FigureCards';
import { CallsLink, KindBadge, ReportExport, useReport } from './reportKit';
import type { PersonRow } from './AnalyticsPeople';

interface Bucket {
  bucket: string;
  total_calls: number;
  inbound_calls: number;
  inbound_answered: number;
  abandoned_calls: number;
  missed_calls: number;
  outbound_calls: number;
  outbound_answered: number;
  internal_calls: number;
  talk_secs: number;
}

interface ActivityRow {
  sessions: number;
  first_login: string | null;
  last_logout: string | null;
  logged_in: boolean;
  registered_secs: number;
  logged_in_secs: number;
  queue_login_secs: number;
  available_secs: number;
  idle_secs: number;
  on_call_secs: number;
  wrap_secs: number;
  not_ready_secs: number;
  dnd_secs: number;
  occupancy_pct: number | null;
  pause_pct: number | null;
  ring_no_answer: number;
  rejected: number;
  pauses_by_reason: Record<string, number>;
}

interface PersonResponse {
  person: PersonRow;
  short_ring_secs: number;
  by_hour: Bucket[];
  by_day: Bucket[];
  activity: ActivityRow | null;
  reasons: { code: string; label: string; productive: boolean }[];
  queues: { queue: string; name: string | null; calls: number; answered: number; missed: number; talk_secs: number }[];
  quality: { legs: number; good: number; fair: number; poor: number; avg_mes: number | null; avg_jitter_ms: number | null; avg_loss_pct: number | null } | null;
}

type PersonTab = 'overview' | 'activity' | 'calls' | 'adherence' | 'queues';

const tooltipStyle = { background: 'var(--bg-card)', border: '1px solid var(--border-accent)', borderRadius: 'var(--radius-md)', fontSize: 'var(--text-xs)' };
const axisTick = { fontSize: 11, fill: 'var(--text-muted)' };

/** One figure of the person, as every summary in the app draws it (FigureCards StatCard). */
function Figure({ icon, label, value, hint, onOpen }: {
  icon: React.ReactNode; label: string; value: string; hint?: string; onOpen?: (() => void) | null;
}) {
  return <StatCard icon={icon} label={label} value={value} desc={hint} onClick={onOpen ?? undefined} />;
}

/**
 * One person's page (Analytics -> People -> a name): their figures for the period, when
 * their calls came, what they did with their time, and their calls. Agents also get their
 * adherence and the queues they work; an extension has neither.
 */
export function AnalyticsPerson({ ext, dateRange, onBack }: { ext: string; dateRange: DateRange; onBack: () => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<PersonTab>('overview');
  const [timeline, setTimeline] = useState(false);
  const open = useOpenCalls();
  const n = (v: number) => v.toLocaleString();
  /** Opens the person's calls behind a figure, for the period; null where calls cannot be opened. */
  const calls = (f: CallFilter) => (open ? () => open({ from: dateRange.from, to: dateRange.to, ...f }) : null);
  const { data, loading, error } = useReport<PersonResponse>(`person/${encodeURIComponent(ext)}`, dateRange);

  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) {
    return (
      <div className="u-col u-gap-3">
        <button type="button" className="btn btn-ghost btn-sm u-self-start" onClick={onBack}><ArrowLeft size={14} />{t('analytics.people.back', 'All people')}</button>
        <Alert>{t('analytics.error')}</Alert>
      </div>
    );
  }
  const p = data.person;
  const a = data.activity;
  const isAgent = p.kind === 'agent';
  const name = p.name || p.extension;
  const tabs = [
    { key: 'overview', label: t('analytics.person.overview', 'Overview'), icon: <LayoutDashboard size={14} /> },
    { key: 'activity', label: t('analytics.person.activity', 'Activity & timeline'), icon: <Activity size={14} /> },
    { key: 'calls', label: t('analytics.person.calls', 'Calls'), icon: <PhoneCall size={14} /> },
    ...(isAgent ? [
      { key: 'adherence', label: t('analytics.nav.adherence', 'Adherence'), icon: <UserCheck size={14} /> },
      { key: 'queues', label: t('analytics.person.queues', 'Queues'), icon: <Layers size={14} /> },
    ] : []),
  ];
  const hourOpen = (b: Bucket) => open?.({ agent: ext, hour: Number(b.bucket), from: dateRange.from, to: dateRange.to });
  const dayOpen = (b: Bucket) => open?.({ agent: ext, from: b.bucket, to: b.bucket });
  // The hour chart shows the working part of the day: first to last busy hour.
  const busy = data.by_hour.map((b) => b.total_calls > 0);
  const byHour = busy.includes(true) ? data.by_hour.slice(busy.indexOf(true), busy.lastIndexOf(true) + 1) : data.by_hour;
  const pauseReasons = data.reasons.filter((r) => (a?.pauses_by_reason?.[r.code] ?? 0) > 0);

  const queueCols: Column<PersonResponse['queues'][number]>[] = [
    { key: 'queue', header: t('fields.queue', 'Queue'), primary: true, cell: (q) => (q.name ? `${q.queue} · ${q.name}` : q.queue) },
    { key: 'calls', header: t('analytics.person.queueCalls', 'Calls'), align: 'end', cell: (q) => <CallsLink value={q.calls} filter={{ agent: ext, queue: q.queue }} dateRange={dateRange} /> },
    { key: 'answered', header: t('metrics.answered', 'Answered'), align: 'end', cell: (q) => <CallsLink value={q.answered} filter={{ agent: ext, queue: q.queue, status: TALKED }} dateRange={dateRange} /> },
    { key: 'missed', header: t('metrics.missed', 'Missed'), align: 'end', cell: (q) => <CallsLink value={q.missed} filter={{ agent: ext, queue: q.queue, status: NOT_TALKED }} dateRange={dateRange} /> },
    { key: 'talk', header: t('metrics.talkTime', 'Talk time'), align: 'end', cell: (q) => fmtSecs(q.talk_secs) },
  ];

  return (
    <div className="u-col u-gap-4">
      <div className="an-person-head">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}><ArrowLeft size={14} />{t('analytics.people.back', 'All people')}</button>
        <div className="an-person-title">
          <h2>{name}</h2>
          <span className="u-fg-muted">{p.extension}</span>
          <KindBadge kind={p.kind} />
          {p.queues.map((q) => <Badge key={q} tone="neutral">{t('analytics.person.queueChip', { defaultValue: 'Queue {{q}}', q })}</Badge>)}
        </div>
        <ReportExport report="people" dateRange={dateRange} />
      </div>

      <StatRow>
        <Figure icon={<PhoneCall size={16} />} label={t('analytics.queues.total', 'Total')} value={n(p.total_calls)} onOpen={calls({ agent: ext })} />
        <Figure icon={<PhoneCall size={16} />} label={t('metrics.answered', 'Answered')} value={n(p.answered_calls)} onOpen={calls({ agent: ext, status: TALKED })} />
        <Figure icon={<PhoneMissed size={16} />} label={t('metrics.missed', 'Missed')} value={n(p.missed_calls)}
                hint={p.missed_short || p.missed_while_busy ? `${p.missed_short} ${t('analytics.people.short', 'short')} · ${p.missed_while_busy} ${t('analytics.people.busy', 'while busy')}` : undefined}
                onOpen={calls({ agent: ext, direction: 'IN', status: NOT_TALKED })} />
        <Figure icon={<Percent size={16} />} label={t('metrics.answerRate', 'Answer rate')} value={fmtPct(p.answer_rate)} />
        <Figure icon={<PhoneOutgoing size={16} />} label={t('direction.outbound', 'Outbound')} value={n(p.outbound_calls)} onOpen={calls({ agent: ext, direction: 'OUT' })} />
        <Figure icon={<ArrowLeftRight size={16} />} label={t('direction.internal', 'Internal')} value={n(p.internal_calls)} onOpen={calls({ agent: ext, direction: 'INTERNAL' })} />
        <Figure icon={<Clock size={16} />} label={t('metrics.talkTime', 'Talk time')} value={fmtSecs(p.talk_secs)} />
        <Figure icon={<Timer size={16} />} label={t('metrics.aht', 'AHT')} value={fmtSecs(p.aht_secs)} />
        {isAgent && <Figure icon={<Gauge size={16} />} label={t('analytics.people.sla', 'SLA %')} value={fmtPct(p.sla_pct)} />}
        {data.quality && <Figure icon={<AudioLines size={16} />} label={t('analytics.person.mes', 'Call quality')}
                                 value={data.quality.avg_mes === null ? '—' : String(data.quality.avg_mes)}
                                 hint={t('analytics.person.mesHint', { defaultValue: '{{n}} legs measured', n: data.quality.legs })} />}
      </StatRow>

      <Tabs tabs={tabs} active={tab} onChange={(k) => setTab(k as PersonTab)} ariaLabel={name} />

      {tab === 'overview' && (
        <>
          <Card icon={BarChart3} title={t('analytics.person.byHour', 'Calls by hour')} description={rangeLabel(dateRange)}>
            <ChartOrTable
              id="person.hour"
              label={t('analytics.person.byHour', 'Calls by hour')}
              chart={
                <div className="an-chart-wrap" dir="ltr">
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={byHour} onClick={(s) => { const b = s?.activePayload?.[0]?.payload as Bucket | undefined; if (b?.total_calls) hourOpen(b); }}>
                      <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="bucket" tick={axisTick} axisLine={false} tickLine={false} />
                      <YAxis tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} width={32} />
                      <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--bg-tertiary)' }} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="inbound_answered" stackId="a" name={t('analytics.person.inAnswered', 'Inbound answered')} fill="var(--chart-inbound)" className="an-bar-clickable" />
                      <Bar dataKey="missed_calls" stackId="a" name={t('metrics.missed', 'Missed')} fill="var(--accent-danger)" className="an-bar-clickable" />
                      <Bar dataKey="outbound_calls" stackId="a" name={t('direction.outbound', 'Outbound')} fill="var(--chart-outbound)" className="an-bar-clickable" />
                      <Bar dataKey="internal_calls" stackId="a" name={t('direction.internal', 'Internal')} fill="var(--chart-internal)" radius={[3, 3, 0, 0]} className="an-bar-clickable" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              }
              rows={data.by_hour}
              rowKey={(b) => b.bucket}
              columns={seriesColumns<Bucket>({ key: 'bucket', header: t('analytics.dist.hour', 'Hour') }, [
                { key: 'total', header: t('analytics.queues.total', 'Total'), value: (b) => b.total_calls },
                { key: 'inAns', header: t('analytics.person.inAnswered', 'Inbound answered'), value: (b) => b.inbound_answered },
                { key: 'missed', header: t('metrics.missed', 'Missed'), value: (b) => b.missed_calls },
                { key: 'out', header: t('direction.outbound', 'Outbound'), value: (b) => b.outbound_calls },
                { key: 'talk', header: t('metrics.talkTime', 'Talk time'), value: (b) => b.talk_secs, format: fmtSecs },
              ])}
            />
          </Card>
          <Card icon={BarChart3} title={t('analytics.person.byDay', 'Calls by day')} description={rangeLabel(dateRange)}>
            <ChartOrTable
              id="person.day"
              label={t('analytics.person.byDay', 'Calls by day')}
              chart={
                <div className="an-chart-wrap" dir="ltr">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart data={data.by_day} onClick={(s) => { const b = s?.activePayload?.[0]?.payload as Bucket | undefined; if (b?.total_calls) dayOpen(b); }}>
                      <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="bucket" tick={axisTick} axisLine={false} tickLine={false} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} width={32} />
                      <ChartTooltip contentStyle={tooltipStyle} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line dataKey="inbound_answered" name={t('analytics.person.inAnswered', 'Inbound answered')} stroke="var(--chart-inbound)" dot={false} strokeWidth={2} />
                      <Line dataKey="missed_calls" name={t('metrics.missed', 'Missed')} stroke="var(--accent-danger)" dot={false} strokeWidth={2} />
                      <Line dataKey="outbound_calls" name={t('direction.outbound', 'Outbound')} stroke="var(--chart-outbound)" dot={false} strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              }
              rows={data.by_day}
              rowKey={(b) => b.bucket}
              columns={seriesColumns<Bucket>({ key: 'bucket', header: t('fields.date', 'Date') }, [
                { key: 'total', header: t('analytics.queues.total', 'Total'), value: (b) => b.total_calls },
                { key: 'inAns', header: t('analytics.person.inAnswered', 'Inbound answered'), value: (b) => b.inbound_answered },
                { key: 'missed', header: t('metrics.missed', 'Missed'), value: (b) => b.missed_calls },
                { key: 'out', header: t('direction.outbound', 'Outbound'), value: (b) => b.outbound_calls },
                { key: 'talk', header: t('metrics.talkTime', 'Talk time'), value: (b) => b.talk_secs, format: fmtSecs },
              ])}
            />
          </Card>
        </>
      )}

      {tab === 'activity' && (
        <Card
          icon={Activity}
          title={t('analytics.person.activity', 'Activity & timeline')}
          description={rangeLabel(dateRange)}
          actions={<button type="button" className="btn btn-ghost btn-sm" onClick={() => setTimeline(true)}><History size={14} />{t('analytics.person.timeline', 'Timeline')}</button>}
        >
          {!a ? <EmptyState size="sm" icon={Activity} title={t('analytics.activity.none', 'No activity recorded in this period')} /> : (
            <div className="u-col u-gap-4">
              <StatRow>
                <Figure icon={<LogIn size={16} />} label={t('analytics.activity.sessions', 'Sessions')} value={n(a.sessions)} />
                <Figure icon={<Phone size={16} />} label={t('analytics.activity.registered', 'Phone registered')} value={fmtSecs(a.registered_secs)} />
                <Figure icon={<LogIn size={16} />} label={t('analytics.activity.loggedIn', 'Logged in')} value={fmtSecs(a.logged_in_secs)} />
                <Figure icon={<UserCheck size={16} />} label={t('analytics.activity.available', 'Available')} value={fmtSecs(a.available_secs)} />
                <Figure icon={<Hourglass size={16} />} label={t('analytics.activity.idle', 'Idle')} value={fmtSecs(a.idle_secs)} />
                <Figure icon={<PhoneCall size={16} />} label={t('analytics.activity.onCall', 'On call')} value={fmtSecs(a.on_call_secs)} />
                <Figure icon={<Timer size={16} />} label={t('analytics.activity.wrap', 'Wrap-up')} value={fmtSecs(a.wrap_secs)} />
                <Figure icon={<Coffee size={16} />} label={t('analytics.activity.paused', 'Paused')} value={fmtSecs(a.not_ready_secs)} hint={a.pause_pct === null ? undefined : fmtPct(a.pause_pct)} />
                <Figure icon={<BellOff size={16} />} label={t('analytics.activity.dnd', 'DND')} value={fmtSecs(a.dnd_secs)} />
                <Figure icon={<Gauge size={16} />} label={t('analytics.activity.occupancy', 'Occupancy')} value={fmtPct(a.occupancy_pct)} />
                <Figure icon={<PhoneMissed size={16} />} label={t('analytics.activity.rona', 'Rings not answered')} value={n(a.ring_no_answer)} />
                <Figure icon={<PhoneOff size={16} />} label={t('analytics.activity.rejected', 'Rings declined')} value={n(a.rejected)} />
              </StatRow>
              {pauseReasons.length > 0 && (
                <Table
                  caption={t('analytics.activity.pauses', 'Pauses by reason')}
                  framed
                  density="compact"
                  rows={pauseReasons}
                  rowKey={(r) => r.code}
                  columns={[
                    { key: 'reason', header: t('analytics.activity.reason', 'Reason'), primary: true, cell: (r) => r.label },
                    { key: 'kind', header: t('analytics.activity.productive', 'Productive'), cell: (r) => (r.productive ? t('common.yes', 'Yes') : t('common.no', 'No')) },
                    { key: 'secs', header: t('analytics.activity.time', 'Time'), align: 'end', cell: (r) => fmtSecs(a.pauses_by_reason[r.code] ?? 0) },
                  ]}
                />
              )}
            </div>
          )}
        </Card>
      )}

      {tab === 'calls' && <AgentCallsView agent={ext} dateRange={dateRange} />}

      {tab === 'adherence' && isAgent && (
        <Card icon={UserCheck} title={t('analytics.nav.adherence', 'Adherence')} description={rangeLabel(dateRange)}>
          {!a ? <EmptyState size="sm" icon={UserCheck} title={t('analytics.activity.none', 'No activity recorded in this period')} /> : (
            <StatRow>
              <Figure icon={<LogIn size={16} />} label={t('agent.adherence.firstOnline', 'First online')} value={a.first_login ? new Date(a.first_login).toLocaleString() : '—'} />
              <Figure icon={<LogOut size={16} />} label={t('agent.adherence.lastOffline', 'Last offline')}
                      value={a.logged_in ? t('analytics.activity.stillIn', 'Still in') : a.last_logout ? new Date(a.last_logout).toLocaleString() : '—'} />
              <Figure icon={<Layers size={16} />} label={t('analytics.activity.queueLogin', 'Logged into queues')} value={fmtSecs(a.queue_login_secs)} />
              <Figure icon={<UserCheck size={16} />} label={t('analytics.activity.available', 'Available')} value={fmtSecs(a.available_secs)} />
              <Figure icon={<Gauge size={16} />} label={t('analytics.activity.occupancy', 'Occupancy')} value={fmtPct(a.occupancy_pct)} />
              <Figure icon={<Coffee size={16} />} label={t('analytics.activity.paused', 'Paused')} value={fmtPct(a.pause_pct)} />
            </StatRow>
          )}
        </Card>
      )}

      {tab === 'queues' && isAgent && (
        <Card icon={Layers} title={t('analytics.person.queues', 'Queues')} description={rangeLabel(dateRange)}>
          <Table caption={t('analytics.person.queues', 'Queues')} framed density="compact" rows={data.queues} rowKey={(q) => q.queue} columns={queueCols}
                 empty={<EmptyState size="sm" icon={Layers} title={t('analytics.empty', 'No data for this period')} />} />
        </Card>
      )}

      {timeline && <AgentTimelineModal agent={ext} name={name} dateRange={dateRange} onClose={() => setTimeline(false)} />}
    </div>
  );
}
