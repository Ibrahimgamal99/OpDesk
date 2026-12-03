import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, Coffee, LayoutList } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, rangeLabel, slaProgressClass } from './analyticsUtils';
import { Alert, Badge, ButtonGroup, Card, EmptyState, Loading, SearchInput, Table } from './ui';
import { PersonName, ReportExport, tipHeader, useReport, useSorted, type PersonKind, type SortableColumn } from './reportKit';

interface ActivityRow {
  extension: string; name: string; kind: PersonKind;
  first_login: string | null; last_logout: string | null; logged_in: boolean; sessions: number;
  registered_secs: number; logged_in_secs: number; queue_login_secs: number; available_secs: number;
  idle_secs: number; idle_dnd_secs: number; on_call_secs: number; wrap_secs: number;
  not_ready_secs: number; break_secs: number; dnd_secs: number;
  outbound_calls: number; outbound_talk_secs: number;
  occupancy_pct: number | null; pause_pct: number | null; ring_no_answer: number; rejected: number;
  pauses_by_reason: Record<string, number>;
}
interface ActivityResponse { people: ActivityRow[]; reasons: { code: string; label: string; productive: boolean }[] }

type KindFilter = 'all' | PersonKind;
type View = 'summary' | 'pauses';

/** ISO timestamp -> local HH:MM, or a dash. */
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');

/**
 * Analytics -> Activity & adherence: what each person did with their time, in one table.
 *
 *   Summary  when they came online and went offline, sessions, time registered / logged in /
 *            available / idle / on a call / wrapping up / paused (and its unpaid break part) /
 *            on DND, outbound calls, occupancy, and the rings they let go or declined;
 *   Pauses   the paused time per reason, one column per reason used in the period.
 *
 * All / Agents / Extensions narrows the people; a name opens the person's page, where the
 * timeline of every status change is.
 */
export function AnalyticsActivity({ dateRange, onOpenPerson }: { dateRange: DateRange; onOpenPerson: (ext: string) => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<KindFilter>('all');
  const [view, setView] = useState<View>('summary');
  const [search, setSearch] = useState('');
  const { data, loading, error } = useReport<ActivityResponse>('activity', dateRange);
  const all = useMemo(() => data?.people ?? [], [data]);
  const q = search.trim().toLowerCase();
  const rows = all.filter((p) => (kind === 'all' || p.kind === kind) && (!q || p.extension.includes(q) || p.name.toLowerCase().includes(q)));
  const reasons = (data?.reasons ?? []).filter((r) => all.some((p) => (p.pauses_by_reason[r.code] ?? 0) > 0));

  const secs = (key: keyof ActivityRow, label: string, tip?: string, className?: string): SortableColumn<ActivityRow> => ({
    key: String(key), align: 'end', sortValue: (p) => p[key] as number,
    ...(tip ? tipHeader(t, `activity.${String(key)}`, label, tip) : { header: label, label }),
    cell: (p) => <span className={className}>{fmtSecs(p[key] as number)}</span>,
  });
  const person: SortableColumn<ActivityRow> = {
    key: 'person', header: t('analytics.people.person', 'Person'), primary: true, sortValue: (p) => (p.name || p.extension).toLowerCase(),
    cell: (p) => <PersonName ext={p.extension} name={p.name} kind={p.kind} onOpen={() => onOpenPerson(p.extension)} />,
  };
  const summary: SortableColumn<ActivityRow>[] = [
    person,
    { key: 'first', align: 'end', sortValue: (p) => p.first_login,
      ...tipHeader(t, 'activity.firstOnline', t('agent.adherence.firstOnline', 'First online'), 'When the phone first came online in the period.'),
      cell: (p) => clock(p.first_login) },
    { key: 'last', align: 'end', sortValue: (p) => (p.logged_in ? '~' : p.last_logout),
      ...tipHeader(t, 'activity.lastOffline', t('agent.adherence.lastOffline', 'Last offline'), 'When the phone last went offline. "Online" while it still is.'),
      cell: (p) => (p.logged_in ? <Badge tone="success">{t('agent.adherence.onlineNow', 'Online')}</Badge> : clock(p.last_logout)) },
    { key: 'sessions', header: t('analytics.activity.sessions', 'Sessions'), label: t('analytics.activity.sessions', 'Sessions'), align: 'end',
      sortValue: (p) => p.sessions, cell: (p) => p.sessions },
    secs('registered_secs', t('analytics.activity.registered', 'Phone registered'), 'How long the phone was registered (online) in the period.', 'u-semibold'),
    { ...secs('queue_login_secs', t('analytics.activity.queueLogin', 'Logged into queues'), 'Time logged into the queues. Plain extensions have none.'),
      cell: (p) => (p.kind === 'extension' && !p.queue_login_secs ? '—' : fmtSecs(p.queue_login_secs)) },
    secs('available_secs', t('analytics.activity.available', 'Available'), 'Ready to work: idle, on a call, or wrapping up.', 'an-fg-ready'),
    { ...secs('idle_secs', t('analytics.activity.idle', 'Idle'), 'Available with no call. The part spent with DND on is shown beside it.'),
      cell: (p) => (
        <span>
          {fmtSecs(p.idle_secs)}
          {!!p.idle_dnd_secs && <span className="u-fg-danger" title={t('agent.adherence.idleOnDnd', 'Idle on DND')}> · {fmtSecs(p.idle_dnd_secs)}</span>}
        </span>
      ) },
    secs('on_call_secs', t('analytics.activity.onCall', 'On call'), undefined, 'an-fg-on-call'),
    secs('wrap_secs', t('analytics.activity.wrap', 'Wrap-up'), undefined, 'an-fg-wrap'),
    { ...secs('not_ready_secs', t('analytics.activity.paused', 'Paused'), 'On a break or not ready, every reason together. The unpaid break part is under it.'),
      cell: (p) => (
        <div className="u-col an-cell-end">
          <span>{fmtSecs(p.not_ready_secs)}</span>
          {!!p.break_secs && <span className="u-fg-warning u-text-xs">{t('analytics.activity.breakPart', { defaultValue: 'break {{t}}', t: fmtSecs(p.break_secs) })}</span>}
        </div>
      ) },
    secs('dnd_secs', t('analytics.activity.dnd', 'DND'), 'Do Not Disturb was on: inbound calls blocked. Outbound calls still work.', 'u-fg-danger'),
    { key: 'outbound', align: 'end', sortValue: (p) => p.outbound_calls,
      ...tipHeader(t, 'activity.outbound', t('direction.outbound', 'Outbound'), 'Outbound calls placed, with the talk time of the answered ones.'),
      cell: (p) => (
        <span>
          {p.outbound_calls}
          {!!p.outbound_talk_secs && <span className="u-fg-muted u-text-xs"> · {fmtSecs(p.outbound_talk_secs)}</span>}
        </span>
      ) },
    { key: 'occ', align: 'end', sortValue: (p) => p.occupancy_pct,
      ...tipHeader(t, 'activity.occupancy', t('analytics.activity.occupancy', 'Occupancy'), 'Of the time they were available, how much was spent on calls and wrap-up. Over 85% for long is a burnout sign.', '(on call + wrap-up) ÷ available'),
      cell: (p) => (p.occupancy_pct === null ? '—' : (
        <div className="an-sla-cell">
          <Badge tone={p.occupancy_pct >= 70 ? 'success' : p.occupancy_pct >= 40 ? 'neutral' : 'danger'}>{fmtPct(p.occupancy_pct)}</Badge>
          <div className="an-progress">
            <div className={`an-progress-fill u-fill-x ${slaProgressClass(p.occupancy_pct)}`}
                 style={{ '--u-fill': `${Math.min(100, p.occupancy_pct)}%` } as React.CSSProperties} />
          </div>
        </div>
      )) },
    { key: 'rona', align: 'end', sortValue: (p) => p.ring_no_answer,
      ...tipHeader(t, 'activity.rona', t('analytics.activity.rona', 'Rings not answered'), 'Times the phone rang and was not picked up: every ring of a queue or ring group counts.'),
      cell: (p) => <span className={p.ring_no_answer ? 'u-fg-warning' : undefined}>{p.ring_no_answer}</span> },
    { key: 'rejected', align: 'end', sortValue: (p) => p.rejected,
      ...tipHeader(t, 'activity.rejected', t('analytics.activity.rejected', 'Rings declined'), 'Times the call was declined on the phone (busy).'),
      cell: (p) => <span className={p.rejected ? 'u-fg-danger' : undefined}>{p.rejected}</span> },
  ];
  const pauses: SortableColumn<ActivityRow>[] = [
    person,
    { ...secs('not_ready_secs', t('analytics.activity.paused', 'Paused'), 'On a break or not ready, every reason together.'),
      cell: (p) => <div className="u-col an-cell-end"><span className="u-semibold">{fmtSecs(p.not_ready_secs)}</span>{p.pause_pct !== null && <span className="u-fg-muted u-text-xs">{fmtPct(p.pause_pct)}</span>}</div> },
    secs('break_secs', t('agent.adherence.break', 'Break'), 'The unpaid part: reasons not marked productive, such as lunch.', 'u-fg-warning'),
    ...reasons.map<SortableColumn<ActivityRow>>((r) => ({
      key: `reason-${r.code}`, align: 'end', label: r.label,
      header: <span className="u-inline-row u-gap-1">{r.label}{r.productive && <Badge tone="success">{t('analytics.activity.productiveShort', 'Productive')}</Badge>}</span>,
      sortValue: (p) => p.pauses_by_reason[r.code] ?? 0, cell: (p) => fmtSecs(p.pauses_by_reason[r.code] ?? 0),
    })),
  ];
  const table = useSorted(rows, view === 'summary' ? summary : pauses, { key: 'registered_secs', dir: 'desc' });
  const agents = all.filter((p) => p.kind === 'agent').length;
  const title = t('analytics.activity.title', 'Activity & adherence');

  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) return <Alert>{t('analytics.error')}</Alert>;
  return (
    <Card icon={Activity} title={title} description={rangeLabel(dateRange)}
          actions={<ReportExport report="activity" dateRange={dateRange} />}>
      <div className="u-col u-gap-3">
        <div className="u-row u-gap-2 u-wrap">
          <ButtonGroup<View> value={view} onChange={setView} ariaLabel={title} options={[
            { value: 'summary', label: t('analytics.activity.summary', 'Summary'), icon: <LayoutList size={13} /> },
            { value: 'pauses', label: t('analytics.activity.pauses', 'Pauses by reason'), icon: <Coffee size={13} /> },
          ]} />
          <ButtonGroup<KindFilter> value={kind} onChange={setKind} ariaLabel={t('analytics.people.kindFilter', 'Show')} options={[
            { value: 'all', label: t('analytics.people.all', { defaultValue: 'All ({{n}})', n: all.length }) },
            { value: 'agent', label: t('analytics.people.agents', { defaultValue: 'Agents ({{n}})', n: agents }) },
            { value: 'extension', label: t('analytics.people.extensions', { defaultValue: 'Extensions ({{n}})', n: all.length - agents }) },
          ]} />
          <div className="u-flex-1">
            <SearchInput value={search} onChange={setSearch} label={t('analytics.people.search', 'Search name or extension')}
                         placeholder={t('analytics.people.search', 'Search name or extension')} />
          </div>
        </div>
        <Table caption={title} className="an-sticky-first" framed density="compact" rowKey={(p) => p.extension}
               onRowClick={(p) => onOpenPerson(p.extension)} {...table}
               empty={<EmptyState size="sm" icon={Activity} title={t('analytics.activity.none', 'No activity recorded in this period')} />} />
      </div>
    </Card>
  );
}
