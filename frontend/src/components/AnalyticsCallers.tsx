import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, Network, PhoneIncoming, PhoneOutgoing, Repeat, Signpost } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, fmtSecs, rangeLabel } from './analyticsUtils';
import { Alert, Card, EmptyState, Loading, Table } from './ui';
import { NOT_TALKED, TALKED } from '../lib/callExplore';
import { CallsLink, PersonName, ReportExport, Segmented, useReport, useSorted, type SortableColumn } from './reportKit';

interface CallerRow { number: string; name: string | null; calls: number; answered: number; abandoned: number; missed: number; talk_secs: number; last_call: string | null }
interface DestRow { number: string; name: string | null; calls: number; answered: number; talk_secs: number; last_call: string | null }
interface DidRow { did: string; name: string | null; calls: number; answered: number; abandoned: number; missed: number; answer_pct: number | null; avg_wait_secs: number | null; talk_secs: number }
interface CallersResponse {
  unique_callers: number; repeat_callers: number; repeat_pct: number | null; repeat_calls: number; unique_destinations: number;
  top_callers: CallerRow[]; top_destinations: DestRow[]; by_did: DidRow[];
}
interface TrunkRow { trunk: string; calls: number; inbound: number; outbound: number; answered: number; talk_secs: number; peak_concurrent: number; peak_at: string | null }
interface TransferRow { from: string; from_name: string | null; to: string; to_name: string | null; transfers: number; blind: number; attended: number; last_at: string | null }

type View = 'callers' | 'destinations' | 'dids' | 'trunks' | 'transfers';

const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '—');

/**
 * Analytics -> Callers & lines: who calls and how often (repeat callers), who the agents
 * call, the lines (DIDs) calls come in on, the trunks they travel over (with the busiest
 * moment) and who transferred calls to whom. Every count opens its calls.
 */
export function AnalyticsCallers({ dateRange }: { dateRange: DateRange }) {
  const { t } = useTranslation();
  const [view, setView] = useState<View>('callers');
  const callers = useReport<CallersResponse>('callers', dateRange);
  const trunks = useReport<{ trunks: TrunkRow[]; restricted: boolean }>('trunks', dateRange);
  const transfers = useReport<{ transfers: TransferRow[]; total: number }>('transfers', dateRange);
  const c = callers.data;

  const callerCols: SortableColumn<CallerRow>[] = [
    { key: 'number', header: t('analytics.callers.number', 'Number'), primary: true, sortValue: (r) => r.number,
      cell: (r) => <div className="u-col"><span className="u-semibold">{r.number}</span>{r.name && <span className="u-fg-muted u-text-xs">{r.name}</span>}</div> },
    { key: 'calls', header: t('analytics.service.calls', 'Calls'), align: 'end', sortValue: (r) => r.calls,
      cell: (r) => <CallsLink className="u-semibold" value={r.calls} filter={{ number: r.number, direction: 'IN' }} dateRange={dateRange} /> },
    { key: 'answered', header: t('metrics.answered', 'Answered'), align: 'end', sortValue: (r) => r.answered,
      cell: (r) => <CallsLink value={r.answered} filter={{ number: r.number, direction: 'IN', status: TALKED }} dateRange={dateRange} /> },
    { key: 'abandoned', header: t('metrics.abandoned', 'Abandoned'), align: 'end', sortValue: (r) => r.abandoned,
      cell: (r) => <CallsLink className={r.abandoned ? 'u-fg-danger' : undefined} value={r.abandoned} filter={{ number: r.number, status: 'ABANDONED' }} dateRange={dateRange} /> },
    { key: 'missed', header: t('metrics.missed', 'Missed'), align: 'end', sortValue: (r) => r.missed, cell: (r) => r.missed.toLocaleString() },
    { key: 'talk', header: t('metrics.talkTime', 'Talk time'), align: 'end', sortValue: (r) => r.talk_secs, cell: (r) => fmtSecs(r.talk_secs) },
    { key: 'last', header: t('analytics.callers.last', 'Last call'), sortValue: (r) => r.last_call, hideOnMobile: true, cell: (r) => when(r.last_call) },
  ];
  const destCols: SortableColumn<DestRow>[] = [
    { key: 'number', header: t('analytics.callers.number', 'Number'), primary: true, sortValue: (r) => r.number,
      cell: (r) => <div className="u-col"><span className="u-semibold">{r.number}</span>{r.name && <span className="u-fg-muted u-text-xs">{r.name}</span>}</div> },
    { key: 'calls', header: t('analytics.service.calls', 'Calls'), align: 'end', sortValue: (r) => r.calls,
      cell: (r) => <CallsLink className="u-semibold" value={r.calls} filter={{ number: r.number, direction: 'OUT' }} dateRange={dateRange} /> },
    { key: 'answered', header: t('metrics.answered', 'Answered'), align: 'end', sortValue: (r) => r.answered,
      cell: (r) => <CallsLink value={r.answered} filter={{ number: r.number, direction: 'OUT', status: TALKED }} dateRange={dateRange} /> },
    { key: 'rate', header: t('analytics.dist.answerPct', 'Answered %'), align: 'end', sortValue: (r) => (r.calls ? r.answered / r.calls : null),
      cell: (r) => fmtPct(r.calls ? Math.round((r.answered / r.calls) * 1000) / 10 : null) },
    { key: 'talk', header: t('metrics.talkTime', 'Talk time'), align: 'end', sortValue: (r) => r.talk_secs, cell: (r) => fmtSecs(r.talk_secs) },
    { key: 'last', header: t('analytics.callers.last', 'Last call'), sortValue: (r) => r.last_call, hideOnMobile: true, cell: (r) => when(r.last_call) },
  ];
  const didCols: SortableColumn<DidRow>[] = [
    { key: 'did', header: 'DID', primary: true, sortValue: (r) => r.did,
      cell: (r) => <div className="u-col"><span className="u-semibold">{r.did}</span>{r.name && <span className="u-fg-muted u-text-xs">{r.name}</span>}</div> },
    { key: 'calls', header: t('analytics.service.calls', 'Calls'), align: 'end', sortValue: (r) => r.calls,
      cell: (r) => <CallsLink className="u-semibold" value={r.calls} filter={{ did: r.did }} dateRange={dateRange} /> },
    { key: 'answered', header: t('metrics.answered', 'Answered'), align: 'end', sortValue: (r) => r.answered,
      cell: (r) => <CallsLink value={r.answered} filter={{ did: r.did, status: TALKED }} dateRange={dateRange} /> },
    { key: 'abandoned', header: t('metrics.abandoned', 'Abandoned'), align: 'end', sortValue: (r) => r.abandoned,
      cell: (r) => <CallsLink value={r.abandoned} filter={{ did: r.did, status: 'ABANDONED' }} dateRange={dateRange} /> },
    { key: 'missed', header: t('metrics.missed', 'Missed'), align: 'end', sortValue: (r) => r.missed,
      cell: (r) => <CallsLink value={r.missed} filter={{ did: r.did, status: NOT_TALKED }} dateRange={dateRange} /> },
    { key: 'rate', header: t('analytics.dist.answerPct', 'Answered %'), align: 'end', sortValue: (r) => r.answer_pct, cell: (r) => fmtPct(r.answer_pct) },
    { key: 'wait', header: t('analytics.dist.avgWait', 'Avg wait'), align: 'end', sortValue: (r) => r.avg_wait_secs, cell: (r) => fmtSecs(r.avg_wait_secs) },
    { key: 'talk', header: t('metrics.talkTime', 'Talk time'), align: 'end', sortValue: (r) => r.talk_secs, cell: (r) => fmtSecs(r.talk_secs) },
  ];
  const trunkCols: SortableColumn<TrunkRow>[] = [
    { key: 'trunk', header: t('analytics.callers.trunk', 'Trunk'), primary: true, sortValue: (r) => r.trunk, cell: (r) => <span className="u-semibold">{r.trunk}</span> },
    { key: 'calls', header: t('analytics.service.calls', 'Calls'), align: 'end', sortValue: (r) => r.calls, cell: (r) => r.calls.toLocaleString() },
    { key: 'in', header: t('direction.inbound', 'Inbound'), align: 'end', sortValue: (r) => r.inbound, cell: (r) => r.inbound.toLocaleString() },
    { key: 'out', header: t('direction.outbound', 'Outbound'), align: 'end', sortValue: (r) => r.outbound, cell: (r) => r.outbound.toLocaleString() },
    { key: 'answered', header: t('metrics.answered', 'Answered'), align: 'end', sortValue: (r) => r.answered, cell: (r) => r.answered.toLocaleString() },
    { key: 'talk', header: t('metrics.talkTime', 'Talk time'), align: 'end', sortValue: (r) => r.talk_secs, cell: (r) => fmtSecs(r.talk_secs) },
    { key: 'peak', header: t('analytics.callers.peak', 'Busiest (calls at once)'), align: 'end', sortValue: (r) => r.peak_concurrent,
      cell: (r) => <div className="u-col an-cell-end"><span className="u-semibold">{r.peak_concurrent}</span><span className="u-fg-muted u-text-xs">{when(r.peak_at)}</span></div> },
  ];
  const transferCols: SortableColumn<TransferRow>[] = [
    { key: 'from', header: t('analytics.callers.from', 'From'), primary: true, sortValue: (r) => r.from, cell: (r) => <PersonName ext={r.from} name={r.from_name} /> },
    { key: 'to', header: t('analytics.callers.to', 'To'), sortValue: (r) => r.to, cell: (r) => <PersonName ext={r.to} name={r.to_name} /> },
    { key: 'transfers', header: t('analytics.callers.transfers', 'Transfers'), align: 'end', sortValue: (r) => r.transfers, cell: (r) => <span className="u-semibold">{r.transfers}</span> },
    { key: 'blind', header: t('analytics.callers.blind', 'Blind'), align: 'end', sortValue: (r) => r.blind, cell: (r) => r.blind },
    { key: 'attended', header: t('analytics.callers.attended', 'Attended'), align: 'end', sortValue: (r) => r.attended, cell: (r) => r.attended },
    { key: 'last', header: t('analytics.callers.last', 'Last call'), sortValue: (r) => r.last_at, hideOnMobile: true, cell: (r) => when(r.last_at) },
  ];

  const callerT = useSorted(c?.top_callers ?? [], callerCols);
  const destT = useSorted(c?.top_destinations ?? [], destCols);
  const didT = useSorted(c?.by_did ?? [], didCols);
  const trunkT = useSorted(trunks.data?.trunks ?? [], trunkCols);
  const transferT = useSorted(transfers.data?.transfers ?? [], transferCols);

  const views: { value: View; label: string }[] = [
    { value: 'callers', label: t('analytics.callers.callers', 'Callers') },
    { value: 'destinations', label: t('analytics.callers.destinations', 'Destinations') },
    { value: 'dids', label: t('analytics.callers.dids', 'Lines (DIDs)') },
    { value: 'trunks', label: t('analytics.callers.trunks', 'Trunks') },
    { value: 'transfers', label: t('analytics.callers.transfers', 'Transfers') },
  ];
  const reportKey = view === 'trunks' ? 'trunks' : view === 'transfers' ? 'transfers' : 'callers';
  const empty = (icon: typeof Repeat, title: string) => <EmptyState size="sm" icon={icon} title={title} />;
  const noData = t('analytics.empty', 'No data for this period');

  return (
    <div className="u-col u-gap-4">
      {c && (
        <div className="an-person-figures">
          <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.callers.unique', 'Callers')}</span>
            <span className="an-person-figure-value">{c.unique_callers.toLocaleString()}</span></div>
          <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.callers.repeat', 'Called more than once')}</span>
            <span className="an-person-figure-value">{c.repeat_callers.toLocaleString()}</span>
            <span className="an-person-figure-hint">{fmtPct(c.repeat_pct)} · {t('analytics.callers.repeatCalls', { defaultValue: '{{n}} calls', n: c.repeat_calls.toLocaleString() })}</span></div>
          <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.callers.uniqueDest', 'Numbers called')}</span>
            <span className="an-person-figure-value">{c.unique_destinations.toLocaleString()}</span></div>
          <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.callers.didCount', 'Lines used')}</span>
            <span className="an-person-figure-value">{c.by_did.length}</span></div>
          {transfers.data && <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.callers.transfers', 'Transfers')}</span>
            <span className="an-person-figure-value">{transfers.data.total.toLocaleString()}</span></div>}
        </div>
      )}
      <Card
        icon={view === 'callers' ? PhoneIncoming : view === 'destinations' ? PhoneOutgoing : view === 'dids' ? Signpost : view === 'trunks' ? Network : ArrowLeftRight}
        title={views.find((v) => v.value === view)?.label}
        description={rangeLabel(dateRange)}
        actions={<ReportExport report={reportKey} dateRange={dateRange} />}
      >
        <div className="u-col u-gap-3">
          <Segmented<View> value={view} onChange={setView} options={views} label={t('analytics.callers.view', 'Show')} />
          {view === 'trunks' ? (
            trunks.loading && !trunks.data ? <Loading size="sm" label={t('analytics.loading')} /> : trunks.error ? <Alert>{t('analytics.error')}</Alert>
              : trunks.data?.restricted ? <Alert tone="info">{t('analytics.callers.trunksAdmin', 'Trunks carry the whole PBX’s calls, so only an admin sees them.')}</Alert>
              : <Table caption={t('analytics.callers.trunks', 'Trunks')} framed density="compact" rowKey={(r) => r.trunk} {...trunkT} empty={empty(Network, noData)} />
          ) : view === 'transfers' ? (
            transfers.loading && !transfers.data ? <Loading size="sm" label={t('analytics.loading')} /> : transfers.error ? <Alert>{t('analytics.error')}</Alert>
              : <Table caption={t('analytics.callers.transfers', 'Transfers')} framed density="compact" rowKey={(r) => `${r.from}>${r.to}`} {...transferT}
                       empty={empty(ArrowLeftRight, t('analytics.callers.noTransfers', 'No transfers recorded in this period'))} />
          ) : callers.loading && !c ? <Loading size="sm" label={t('analytics.loading')} /> : callers.error || !c ? <Alert>{t('analytics.error')}</Alert>
            : view === 'callers' ? <Table caption={t('analytics.callers.callers', 'Callers')} framed density="compact" rowKey={(r) => r.number} {...callerT} empty={empty(PhoneIncoming, noData)} />
            : view === 'destinations' ? <Table caption={t('analytics.callers.destinations', 'Destinations')} framed density="compact" rowKey={(r) => r.number} {...destT} empty={empty(PhoneOutgoing, noData)} />
            : <Table caption={t('analytics.callers.dids', 'Lines (DIDs)')} framed density="compact" rowKey={(r) => r.did} {...didT} empty={empty(Signpost, noData)} />}
        </div>
      </Card>
    </div>
  );
}
