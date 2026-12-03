import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, rangeLabel } from './analyticsUtils';
import { Alert, Card, EmptyState, Loading, SearchInput, Table } from './ui';
import { PersonName, ReportExport, Segmented, tipHeader, useReport, useSorted, type PersonKind, type SortableColumn } from './reportKit';

interface ActivityRow {
  extension: string; name: string; kind: PersonKind;
  first_login: string | null; last_logout: string | null; logged_in: boolean; sessions: number;
  registered_secs: number; logged_in_secs: number; queue_login_secs: number; available_secs: number; idle_secs: number;
  on_call_secs: number; wrap_secs: number; not_ready_secs: number; dnd_secs: number;
  occupancy_pct: number | null; pause_pct: number | null; ring_no_answer: number; rejected: number;
  pauses_by_reason: Record<string, number>;
}
interface ActivityResponse { people: ActivityRow[]; reasons: { code: string; label: string; productive: boolean }[] }

type KindFilter = 'all' | PersonKind;

/**
 * Analytics -> Activity: what each person did with their time. Sessions, phone registered,
 * logged in, available / idle / on a call / wrap-up / paused / DND, occupancy, the pauses by
 * reason (one column per reason used in the period), and the rings they let go or declined.
 * The name opens the person's page (with their timeline).
 */
export function AnalyticsActivity({ dateRange, onOpenPerson }: { dateRange: DateRange; onOpenPerson: (ext: string) => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<KindFilter>('all');
  const [search, setSearch] = useState('');
  const { data, loading, error } = useReport<ActivityResponse>('activity', dateRange);
  const all = useMemo(() => data?.people ?? [], [data]);
  const q = search.trim().toLowerCase();
  const rows = all.filter((p) => (kind === 'all' || p.kind === kind) && (!q || p.extension.includes(q) || p.name.toLowerCase().includes(q)));
  const reasons = (data?.reasons ?? []).filter((r) => all.some((p) => (p.pauses_by_reason[r.code] ?? 0) > 0));
  const secs = (key: keyof ActivityRow, label: string, tip?: string, hideOnMobile = false): SortableColumn<ActivityRow> => ({
    key: String(key), align: 'end', hideOnMobile, sortValue: (p) => p[key] as number,
    ...(tip ? tipHeader(t, `activity.${String(key)}`, label, tip) : { header: label, label }),
    cell: (p) => fmtSecs(p[key] as number),
  });
  const columns: SortableColumn<ActivityRow>[] = [
    { key: 'person', header: t('analytics.people.person', 'Person'), primary: true, sortValue: (p) => (p.name || p.extension).toLowerCase(),
      cell: (p) => <PersonName ext={p.extension} name={p.name} kind={p.kind} onOpen={() => onOpenPerson(p.extension)} /> },
    { key: 'sessions', header: t('analytics.activity.sessions', 'Sessions'), align: 'end', sortValue: (p) => p.sessions, cell: (p) => p.sessions },
    secs('registered_secs', t('analytics.activity.registered', 'Phone registered'), 'How long the phone was registered (online) in the period.'),
    secs('logged_in_secs', t('analytics.activity.loggedIn', 'Logged in'), 'Time signed in to work: available, on calls, wrap-up and paused.'),
    secs('queue_login_secs', t('analytics.activity.queueLogin', 'Logged into queues'), undefined, true),
    secs('idle_secs', t('analytics.activity.idle', 'Idle'), 'Available and waiting for a call.'),
    secs('on_call_secs', t('analytics.activity.onCall', 'On call')),
    secs('wrap_secs', t('analytics.activity.wrap', 'Wrap-up'), undefined, true),
    { ...secs('not_ready_secs', t('analytics.activity.paused', 'Paused'), 'Time on a break or not ready, every reason together.'),
      cell: (p) => <div className="u-col an-cell-end"><span>{fmtSecs(p.not_ready_secs)}</span>{p.pause_pct !== null && <span className="u-fg-muted u-text-xs">{fmtPct(p.pause_pct)}</span>}</div> },
    ...reasons.map<SortableColumn<ActivityRow>>((r) => ({
      key: `reason-${r.code}`, header: r.label, label: r.label, align: 'end', hideOnMobile: true,
      sortValue: (p) => p.pauses_by_reason[r.code] ?? 0, cell: (p) => fmtSecs(p.pauses_by_reason[r.code] ?? 0),
    })),
    secs('dnd_secs', t('analytics.activity.dnd', 'DND'), undefined, true),
    { key: 'occ', align: 'end', sortValue: (p) => p.occupancy_pct,
      ...tipHeader(t, 'activity.occupancy', t('analytics.activity.occupancy', 'Occupancy'), 'Share of the available time spent on calls and wrap-up.', '(on call + wrap-up) ÷ available'),
      cell: (p) => fmtPct(p.occupancy_pct) },
    { key: 'rona', align: 'end', sortValue: (p) => p.ring_no_answer,
      ...tipHeader(t, 'activity.rona', t('analytics.activity.rona', 'Rings not answered'), 'Times the phone rang and was not picked up: every ring of a queue or ring group counts.'),
      cell: (p) => <span className={p.ring_no_answer ? 'u-fg-warning' : undefined}>{p.ring_no_answer}</span> },
    { key: 'rejected', align: 'end', sortValue: (p) => p.rejected,
      ...tipHeader(t, 'activity.rejected', t('analytics.activity.rejected', 'Rings declined'), 'Times the call was declined on the phone (busy).'),
      cell: (p) => <span className={p.rejected ? 'u-fg-danger' : undefined}>{p.rejected}</span> },
  ];
  const table = useSorted(rows, columns, { key: 'logged_in_secs', dir: 'desc' });
  const agents = all.filter((p) => p.kind === 'agent').length;

  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) return <Alert>{t('analytics.error')}</Alert>;
  return (
    <Card icon={Activity} title={t('analytics.activity.title', 'Activity')} description={rangeLabel(dateRange)}
          actions={<ReportExport report="activity" dateRange={dateRange} />}>
      <div className="u-col u-gap-3">
        <div className="u-row u-gap-2 u-wrap">
          <Segmented<KindFilter> value={kind} onChange={setKind} label={t('analytics.people.kindFilter', 'Show')} options={[
            { value: 'all', label: t('analytics.people.all', { defaultValue: 'All ({{n}})', n: all.length }) },
            { value: 'agent', label: t('analytics.people.agents', { defaultValue: 'Agents ({{n}})', n: agents }) },
            { value: 'extension', label: t('analytics.people.extensions', { defaultValue: 'Extensions ({{n}})', n: all.length - agents }) },
          ]} />
          <div className="u-grow">
            <SearchInput value={search} onChange={setSearch} label={t('analytics.people.search', 'Search name or extension')}
                         placeholder={t('analytics.people.search', 'Search name or extension')} />
          </div>
        </div>
        <Table caption={t('analytics.activity.title', 'Activity')} className="an-sticky-first" framed density="compact" rowKey={(p) => p.extension}
               onRowClick={(p) => onOpenPerson(p.extension)} {...table}
               empty={<EmptyState size="sm" icon={Activity} title={t('analytics.activity.none', 'No activity recorded in this period')} />} />
      </div>
    </Card>
  );
}
