import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Phone } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { analyticsGet, buildDateParams, fmtSecs, kpiTip, useAnalyticsFetch } from './analyticsUtils';
import type { ExtensionStats } from '../types';
import { Alert, Card, EmptyState, Loading, SearchInput, Table, Tooltip, type Column } from './ui';
import { AnalyticsExportButton } from './AnalyticsExport';
import { AgentCallsModal } from './AgentCallsModal';

/**
 * Analytics -> Extensions: every PBX extension in scope, queue agent or not, with its calls
 * over the period. Internal calls count for both sides; quiet extensions are listed with
 * zeros. A row opens that extension's calls.
 */
export function AnalyticsExtensions({ dateRange }: { dateRange: DateRange }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<ExtensionStats | null>(null);
  const { data, loading, error } = useAnalyticsFetch(
    () => analyticsGet<{ extensions: ExtensionStats[] }>(`/api/analytics/extensions?${buildDateParams(dateRange.from, dateRange.to)}`),
    [dateRange],
  );
  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) return <Alert>{t('analytics.error')}</Alert>;

  const q = search.trim().toLowerCase();
  const rows = data.extensions.filter((x) => !q || x.extension.includes(q) || x.name.toLowerCase().includes(q));
  const n = (v: number) => v.toLocaleString();
  // A header with an info tooltip. `label` is set too: the stacked phone cards only
  // take a header's text on their own when the header is a plain string.
  const head = (id: string, label: string, tip: string) => ({
    label,
    header: <span className="u-inline-row u-gap-1">{label}<Tooltip {...kpiTip(t, `analytics.tip.extensions.${id}`, label, undefined, { text: tip })} /></span>,
  });
  const columns: Column<ExtensionStats>[] = [
    { key: 'extension', header: t('fields.extension', 'Extension'), primary: true,
      cell: (x) => <div className="u-col"><span className="u-semibold">{x.name && x.name !== x.extension ? x.name : x.extension}</span><span className="u-fg-muted u-text-xs u-mono">{x.extension}</span></div> },
    { key: 'total', ...head('total', t('analytics.queues.total', 'Total'), 'Every call this extension took part in: inbound, outbound and internal.'), align: 'end', cell: (x) => <span className="u-mono u-semibold">{n(x.total_calls)}</span> },
    { key: 'in', header: t('direction.inbound', 'Inbound'), align: 'end', cell: (x) => <span className="u-mono">{n(x.inbound_calls)}</span> },
    { key: 'inAns', header: t('metrics.answered', 'Answered'), align: 'end', cell: (x) => <span className="u-mono">{n(x.inbound_answered)}</span> },
    { key: 'missed', ...head('missed', t('analytics.agents.missed', 'Missed'), 'Inbound calls that rang this extension and were not answered.'), align: 'end',
      cell: (x) => <span className={`u-mono${x.missed_calls ? ' u-fg-danger' : ''}`}>{n(x.missed_calls)}</span> },
    { key: 'out', header: t('direction.outbound', 'Outbound'), align: 'end', cell: (x) => <span className="u-mono">{n(x.outbound_calls)}</span> },
    { key: 'outAns', ...head('outAns', t('analytics.extensions.outAnswered', 'Out answered'), 'Outbound calls the other side picked up.'), align: 'end', cell: (x) => <span className="u-mono">{n(x.outbound_answered)}</span> },
    { key: 'internal', ...head('internal', t('direction.internal', 'Internal'), 'Calls to or from another extension; a call between two extensions counts for both.'), align: 'end', cell: (x) => <span className="u-mono">{n(x.internal_calls)}</span> },
    { key: 'talk', header: t('metrics.talkTime', 'Talk time'), align: 'end', cell: (x) => <span className="u-mono">{fmtSecs(x.talk_secs)}</span> },
    { key: 'aht', header: t('metrics.aht', 'AHT'), align: 'end', cell: (x) => <span className="u-mono">{fmtSecs(x.aht_secs)}</span> },
  ];
  return (
    <div className="u-col u-gap-4">
      <Card
        icon={Phone}
        title={t('analytics.extensions.title', 'Extension performance')}
        description={t('analytics.extensions.count', { count: data.extensions.length, defaultValue: '{{count}} extensions' })}
        actions={<AnalyticsExportButton report="extensions" dateRange={dateRange} title={t('analytics.extensions.export', 'Every extension’s figures as a CSV file')} />}
      >
        <div className="u-col u-gap-3">
          <SearchInput value={search} onChange={setSearch} label={t('analytics.extensions.search', 'Search extension or name')} placeholder={t('analytics.extensions.search', 'Search extension or name')} />
          <Table
            columns={columns}
            rows={rows}
            rowKey={(x) => x.extension}
            onRowClick={setOpen}
            framed
            empty={<EmptyState icon={Phone} size="sm" title={t('analytics.empty', 'No data for this period')} />}
          />
        </div>
      </Card>
      {open && <AgentCallsModal agent={open.extension} name={open.name} dateRange={dateRange} onClose={() => setOpen(null)} />}
    </div>
  );
}
