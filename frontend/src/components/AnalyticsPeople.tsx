import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LineChart, Line, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as ChartTooltip, CartesianGrid, LabelList,
} from 'recharts';
import { BarChart3, Users } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, kpiTip, rangeLabel, useCountInternal } from './analyticsUtils';
import { Alert, Badge, Card, Dropdown, EmptyState, Loading, SearchInput, Table, Tooltip, ButtonGroup } from './ui';
import { ChartOrTable, seriesColumns } from './ChartOrTable';
import { NOT_TALKED, TALKED } from '../lib/callExplore';
import {
  CallsLink, PersonName, ReportExport, tipHeader, useReport, useSorted,
  type PersonKind, type SortableColumn,
} from './reportKit';

/** One row of GET /api/reports/people. */
export interface PersonRow {
  rank: number;
  extension: string;
  name: string;
  kind: PersonKind;
  queues: string[];
  total_calls: number;
  answered_calls: number;
  inbound_calls: number;
  inbound_answered: number;
  missed_calls: number;
  missed_short: number;
  missed_while_busy: number;
  answer_rate: number | null;
  outbound_calls: number;
  outbound_answered: number;
  internal_calls: number;
  talk_secs: number;
  aht_secs: number | null;
  sla_pct: number | null;
  daily_trend: number[];
}

type KindFilter = 'all' | PersonKind;
type CompareKey = 'answered' | 'total' | 'answerRate' | 'talk' | 'aht' | 'missed' | 'outbound';

function RankBadge({ rank }: { rank: number }) {
  const cls = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : '';
  return <span className={`an-rank ${cls}`}>{rank}</span>;
}

export function Sparkline({ data }: { data: number[] }) {
  const varied = Math.max(...data) > Math.min(...data);
  return (
    <div dir="ltr">
      <ResponsiveContainer width={88} height={30}>
        <LineChart data={data.map((v, i) => ({ i, v }))} margin={{ top: 3, right: 3, bottom: 3, left: 3 }}>
          <Line type="monotone" dataKey="v" stroke={varied ? 'var(--accent-primary)' : 'var(--text-muted)'} dot={false} strokeWidth={1.5} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

const nameOf = (p: { extension: string; name?: string | null }) => (p.name && p.name !== p.extension ? p.name : p.extension);

/**
 * Analytics -> People: every agent and extension in one ranked table. Each row is marked
 * Agent (works a queue) or Extension, the switch above narrows to one kind, every figure
 * opens the calls it counted, and the name opens the person's own page.
 */
export function AnalyticsPeople({ dateRange, onOpenPerson }: { dateRange: DateRange; onOpenPerson: (ext: string) => void }) {
  const { t } = useTranslation();
  const countInternal = useCountInternal();
  const [kind, setKind] = useState<KindFilter>('all');
  const [search, setSearch] = useState('');
  const [compareBy, setCompareBy] = useState<CompareKey>('answered');
  const { data, loading, error } = useReport<{ people: PersonRow[]; short_ring_secs: number }>('people', dateRange);

  const all = useMemo(() => data?.people ?? [], [data]);
  const q = search.trim().toLowerCase();
  const people = useMemo(
    () => all.filter((p) => (kind === 'all' || p.kind === kind) && (!q || p.extension.includes(q) || p.name.toLowerCase().includes(q))),
    [all, kind, q],
  );
  const agents = all.filter((p) => p.kind === 'agent').length;
  const short = data?.short_ring_secs ?? 5;

  const columns: SortableColumn<PersonRow>[] = [
    { key: 'rank', header: '#', width: '3rem', cell: (p) => <RankBadge rank={p.rank} />, sortValue: (p) => p.rank },
    {
      key: 'person', header: t('analytics.people.person', 'Person'), primary: true, sortValue: (p) => nameOf(p).toLowerCase(),
      cell: (p) => (
        <PersonName ext={p.extension} name={p.name} kind={p.kind} onOpen={() => onOpenPerson(p.extension)} />
      ),
    },
    {
      key: 'total', align: 'end', sortValue: (p) => p.total_calls,
      ...tipHeader(t, 'people.total', t('analytics.queues.total', 'Total'), 'Every call this person took part in: inbound, outbound and internal.'),
      cell: (p) => <CallsLink className="u-semibold" value={p.total_calls} filter={{ agent: p.extension }} dateRange={dateRange} />,
    },
    {
      key: 'answered', align: 'end', sortValue: (p) => p.answered_calls,
      ...tipHeader(t, 'people.answered', t('metrics.answered', 'Answered'), 'Customer calls (inbound and outbound) that were answered. The table is ranked by this figure.'),
      cell: (p) => <CallsLink value={p.answered_calls} filter={{ agent: p.extension, status: TALKED }} dateRange={dateRange} />,
    },
    {
      key: 'inbound', align: 'end', sortValue: (p) => p.inbound_calls, header: t('direction.inbound', 'Inbound'), label: t('direction.inbound', 'Inbound'),
      cell: (p) => <CallsLink value={p.inbound_calls} filter={{ agent: p.extension, direction: 'IN' }} dateRange={dateRange} />,
    },
    {
      key: 'missed', align: 'end', sortValue: (p) => p.missed_calls,
      ...tipHeader(t, 'people.missed', t('metrics.missed', 'Missed'), `Inbound calls that rang this person and were not answered. Rings shorter than ${short} s and rings while already on a call are shown under it and left out of the answer rate.`),
      cell: (p) => (
        <div className="u-col an-cell-end">
          <CallsLink className={p.missed_calls ? 'u-fg-danger' : undefined} value={p.missed_calls}
                     filter={{ agent: p.extension, direction: 'IN', status: NOT_TALKED }} dateRange={dateRange} />
          {(p.missed_short > 0 || p.missed_while_busy > 0) && (
            <span className="u-fg-muted u-text-xs u-nowrap">
              {[
                p.missed_short ? t('analytics.people.shortRings', { count: p.missed_short, defaultValue: '{{count}} short' }) : null,
                p.missed_while_busy ? t('analytics.people.whileBusy', { count: p.missed_while_busy, defaultValue: '{{count}} while busy' }) : null,
              ].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'answerRate', align: 'end', sortValue: (p) => p.answer_rate,
      ...tipHeader(t, 'people.answerRate', t('metrics.answerRate', 'Answer rate'), 'Inbound calls answered out of the inbound calls this person could have taken.', 'answered ÷ (inbound − short rings − rings while busy)'),
      cell: (p) => fmtPct(p.answer_rate),
    },
    {
      key: 'outbound', align: 'end', sortValue: (p) => p.outbound_calls, header: t('direction.outbound', 'Outbound'), label: t('direction.outbound', 'Outbound'),
      cell: (p) => <CallsLink value={p.outbound_calls} filter={{ agent: p.extension, direction: 'OUT' }} dateRange={dateRange} />,
    },
    ...(countInternal ? [{
      key: 'internal', align: 'end' as const, sortValue: (p: PersonRow) => p.internal_calls,
      ...tipHeader(t, 'people.internal', t('direction.internal', 'Internal'), 'Calls to or from another extension; a call between two extensions counts for both.'),
      cell: (p: PersonRow) => <CallsLink value={p.internal_calls} filter={{ agent: p.extension, direction: 'INTERNAL' }} dateRange={dateRange} />,
    }] : []),
    {
      key: 'aht', align: 'end', sortValue: (p) => p.aht_secs,
      ...tipHeader(t, 'people.aht', t('metrics.aht', 'AHT'), 'Average talk time of the answered customer calls.'),
      cell: (p) => fmtSecs(p.aht_secs),
    },
    {
      key: 'sla', align: 'end', sortValue: (p) => p.sla_pct,
      ...tipHeader(t, 'people.sla', t('analytics.people.sla', 'SLA %'), 'Agents only: answered queue calls picked up inside the queue’s SLA threshold.'),
      cell: (p) => (p.sla_pct === null ? '—' : (
        <Badge tone={p.sla_pct >= 80 ? 'success' : 'danger'}>{fmtPct(p.sla_pct)}</Badge>
      )),
    },
  ];
  const table = useSorted(people, columns, { key: 'rank', dir: 'asc' });

  const compareOptions: { value: CompareKey; label: string; format: 'count' | 'pct' | 'secs'; pick: (p: PersonRow) => number | null }[] = [
    { value: 'answered', label: t('metrics.answered', 'Answered'), format: 'count', pick: (p) => p.answered_calls },
    { value: 'total', label: t('analytics.queues.total', 'Total'), format: 'count', pick: (p) => p.total_calls },
    { value: 'answerRate', label: t('metrics.answerRate', 'Answer rate'), format: 'pct', pick: (p) => p.answer_rate },
    { value: 'talk', label: t('metrics.talkTime', 'Talk time'), format: 'secs', pick: (p) => p.talk_secs },
    { value: 'aht', label: t('metrics.aht', 'AHT'), format: 'secs', pick: (p) => p.aht_secs },
    { value: 'missed', label: t('metrics.missed', 'Missed'), format: 'count', pick: (p) => p.missed_calls },
    { value: 'outbound', label: t('direction.outbound', 'Outbound'), format: 'count', pick: (p) => p.outbound_calls },
  ];
  const compare = compareOptions.find((o) => o.value === compareBy) ?? compareOptions[0];
  const fmtCompare = (v: number) => (compare.format === 'pct' ? fmtPct(v) : compare.format === 'secs' ? fmtSecs(v) : v.toLocaleString());
  const compareRows = people
    .map((p) => ({ ext: p.extension, name: p.name ? `${p.extension} · ${p.name}` : p.extension, value: compare.pick(p) }))
    .filter((r): r is { ext: string; name: string; value: number } => r.value !== null && r.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 30);
  const axisTick = { fontSize: 11, fill: 'var(--text-muted)' };
  const compareTitle = t('analytics.people.compareTitle', 'Compare people');

  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) return <Alert>{t('analytics.error')}</Alert>;

  return (
    <div className="u-col u-gap-4">
      <Card
        icon={Users}
        title={t('analytics.people.title', 'People')}
        description={t('analytics.people.count', {
          defaultValue: '{{agents}} agents · {{extensions}} extensions', agents, extensions: all.length - agents,
        })}
        actions={<ReportExport report="people" dateRange={dateRange} />}
      >
        <div className="u-col u-gap-3">
          <div className="u-row u-gap-2 u-wrap">
            <ButtonGroup<KindFilter>
              value={kind}
              onChange={setKind}
              ariaLabel={t('analytics.people.kindFilter', 'Show')}
              options={[
                { value: 'all', label: t('analytics.people.all', { defaultValue: 'All ({{n}})', n: all.length }) },
                { value: 'agent', label: t('analytics.people.agents', { defaultValue: 'Agents ({{n}})', n: agents }) },
                { value: 'extension', label: t('analytics.people.extensions', { defaultValue: 'Extensions ({{n}})', n: all.length - agents }) },
              ]}
            />
            <div className="u-grow">
              <SearchInput value={search} onChange={setSearch} label={t('analytics.people.search', 'Search name or extension')}
                           placeholder={t('analytics.people.search', 'Search name or extension')} />
            </div>
          </div>
          <Table
            columns={table.columns}
            rows={table.rows}
            rowKey={(p) => p.extension}
            sort={table.sort}
            onSort={table.onSort}
            onRowClick={(p) => onOpenPerson(p.extension)}
            caption={t('analytics.people.title', 'People')}
            className="an-people-table"
            framed
            density="compact"
            empty={<EmptyState size="sm" icon={Users} title={t('analytics.empty', 'No data for this period')} />}
          />
        </div>
      </Card>

      {compareRows.length > 1 && (
        <Card
          icon={BarChart3}
          title={
            <span className="u-inline-row u-gap-1h">
              {compareTitle}
              <Tooltip {...kpiTip(t, 'analytics.tip.people.compare', compareTitle, undefined,
                { text: 'The people shown above on one figure at a time, highest first (up to 30).' })} />
            </span>
          }
          description={rangeLabel(dateRange)}
          actions={
            <Dropdown value={compareBy} onChange={(v) => setCompareBy(v as CompareKey)} size="sm"
                      options={compareOptions.map(({ value, label }) => ({ value, label }))}
                      ariaLabel={t('analytics.agents.compareBy', 'Compare by')} />
          }
        >
          <ChartOrTable
            id="people.compare"
            label={compare.label}
            chart={
              <div className="an-chart-wrap" dir="ltr">
                <ResponsiveContainer width="100%" height={Math.max(120, 32 + compareRows.length * 32)}>
                  <BarChart data={compareRows} layout="vertical" margin={{ top: 4, right: 72, bottom: 0, left: 8 }}
                            onClick={(s) => { const ext = (s?.activePayload?.[0]?.payload as { ext?: string } | undefined)?.ext; if (ext) onOpenPerson(ext); }}>
                    <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false}
                           domain={compare.format === 'pct' ? [0, 100] : [0, 'auto']} allowDecimals={compare.format !== 'count'}
                           tickFormatter={(v) => (compare.format === 'pct' ? `${v}%` : compare.format === 'secs' ? fmtSecs(v) : String(v))} />
                    <YAxis type="category" dataKey="name" tick={axisTick} width={150} axisLine={false} tickLine={false} />
                    <ChartTooltip contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border-accent)', borderRadius: 'var(--radius-md)', fontSize: 'var(--text-xs)' }}
                                  cursor={{ fill: 'var(--bg-tertiary)' }} formatter={(v) => [fmtCompare(Number(v)), compare.label]} />
                    <Bar dataKey="value" name={compare.label} fill="var(--chart-inbound)" radius={[0, 4, 4, 0]} barSize={16} className="an-bar-clickable">
                      <LabelList dataKey="value" position="right" formatter={(v: unknown) => fmtCompare(Number(v))} className="an-bar-label" />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            }
            rows={compareRows}
            rowKey={(r) => r.ext}
            columns={seriesColumns<(typeof compareRows)[number]>({ key: 'name', header: t('analytics.people.person', 'Person') },
              [{ key: 'value', header: compare.label, value: (r) => r.value, format: fmtCompare }])}
          />
        </Card>
      )}
    </div>
  );
}
