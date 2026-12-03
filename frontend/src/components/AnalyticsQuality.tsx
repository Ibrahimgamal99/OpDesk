import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, Network, TriangleAlert, Users } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { fmtPct, kpiTip, rangeLabel } from './analyticsUtils';
import { Alert, Badge, Card, EmptyState, Loading, Table, Tooltip } from './ui';
import { PersonName, ReportExport, Segmented, useReport, useSorted, type SortableColumn } from './reportKit';

interface Group {
  key: string; legs: number; good: number; fair: number; poor: number; poor_pct: number | null;
  avg_mes: number | null; avg_jitter_ms: number | null; avg_loss_pct: number | null; avg_rtt_ms: number | null;
}
interface ExtGroup extends Group { extension: string; name: string | null }
interface TrunkGroup extends Group { trunk: string }
interface WorstLeg {
  linkedid: string; leg: 'agent' | 'carrier'; extension: string | null; channel: string; codec: string | null; at: string;
  mes: number | null; jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null;
}
interface QualityResponse { summary: Group | null; by_extension: ExtGroup[]; by_trunk: TrunkGroup[]; worst: WorstLeg[] }

type View = 'extensions' | 'trunks' | 'worst';

const tone = (mes: number | null) => (mes === null ? 'neutral' : mes >= 80 ? 'success' : mes >= 60 ? 'warning' : 'danger');
const num = (v: number | null, unit = '') => (v === null ? '—' : `${v}${unit}`);

/**
 * Analytics -> Call quality: how the calls sounded, from each leg's RTP report (MES 0-100,
 * jitter, packet loss, round trip), graded as Call History grades them (MES 80 / 60, loss
 * 1 / 5 %, jitter 30 / 60 ms). By extension (the agent's own leg), by trunk (the carrier
 * leg), and the worst legs of the period.
 */
export function AnalyticsQuality({ dateRange }: { dateRange: DateRange }) {
  const { t } = useTranslation();
  const [view, setView] = useState<View>('extensions');
  const { data, loading, error } = useReport<QualityResponse>('quality', dateRange);

  const figureCols = <T extends Group>(): SortableColumn<T>[] => [
    { key: 'legs', header: t('analytics.quality.legs', 'Legs'), align: 'end', sortValue: (g) => g.legs, cell: (g) => g.legs.toLocaleString() },
    { key: 'mes', header: 'MES', align: 'end', sortValue: (g) => g.avg_mes, cell: (g) => <Badge tone={tone(g.avg_mes)}>{num(g.avg_mes)}</Badge> },
    { key: 'poor', header: t('analytics.quality.poor', 'Poor'), align: 'end', sortValue: (g) => g.poor_pct,
      cell: (g) => <span className={g.poor ? 'u-fg-danger' : undefined}>{g.poor} ({fmtPct(g.poor_pct)})</span> },
    { key: 'jitter', header: t('analytics.quality.jitter', 'Jitter'), align: 'end', sortValue: (g) => g.avg_jitter_ms, cell: (g) => num(g.avg_jitter_ms, ' ms') },
    { key: 'loss', header: t('analytics.quality.loss', 'Loss'), align: 'end', sortValue: (g) => g.avg_loss_pct, cell: (g) => num(g.avg_loss_pct, ' %') },
    { key: 'rtt', header: t('analytics.quality.rtt', 'Round trip'), align: 'end', hideOnMobile: true, sortValue: (g) => g.avg_rtt_ms, cell: (g) => num(g.avg_rtt_ms, ' ms') },
  ];
  const extT = useSorted(data?.by_extension ?? [], [
    { key: 'ext', header: t('fields.extension', 'Extension'), primary: true, sortValue: (g: ExtGroup) => g.extension, cell: (g: ExtGroup) => <PersonName ext={g.extension} name={g.name} /> },
    ...figureCols<ExtGroup>(),
  ]);
  const trunkT = useSorted(data?.by_trunk ?? [], [
    { key: 'trunk', header: t('analytics.callers.trunk', 'Trunk'), primary: true, sortValue: (g: TrunkGroup) => g.trunk, cell: (g: TrunkGroup) => <span className="u-semibold">{g.trunk}</span> },
    ...figureCols<TrunkGroup>(),
  ]);
  const worstT = useSorted(data?.worst ?? [], [
    { key: 'at', header: t('fields.date', 'Date'), primary: true, sortValue: (l: WorstLeg) => l.at, cell: (l: WorstLeg) => new Date(l.at).toLocaleString() },
    { key: 'leg', header: t('analytics.quality.leg', 'Leg'), sortValue: (l: WorstLeg) => l.leg,
      cell: (l: WorstLeg) => (l.leg === 'agent' ? `${t('analytics.quality.agentLeg', 'Extension')} ${l.extension ?? ''}` : `${t('analytics.quality.carrierLeg', 'Carrier')} ${l.channel.split('/')[1]?.split('-')[0] ?? ''}`) },
    { key: 'codec', header: t('analytics.quality.codec', 'Codec'), hideOnMobile: true, cell: (l: WorstLeg) => l.codec ?? '—' },
    { key: 'mes', header: 'MES', align: 'end', sortValue: (l: WorstLeg) => l.mes, cell: (l: WorstLeg) => <Badge tone={tone(l.mes)}>{num(l.mes)}</Badge> },
    { key: 'jitter', header: t('analytics.quality.jitter', 'Jitter'), align: 'end', sortValue: (l: WorstLeg) => l.jitter_ms, cell: (l: WorstLeg) => num(l.jitter_ms, ' ms') },
    { key: 'loss', header: t('analytics.quality.loss', 'Loss'), align: 'end', sortValue: (l: WorstLeg) => l.loss_pct, cell: (l: WorstLeg) => num(l.loss_pct, ' %') },
    { key: 'rtt', header: t('analytics.quality.rtt', 'Round trip'), align: 'end', sortValue: (l: WorstLeg) => l.rtt_ms, cell: (l: WorstLeg) => num(l.rtt_ms, ' ms') },
  ] as SortableColumn<WorstLeg>[]);

  if (loading && !data) return <Loading size="sm" label={t('analytics.loading')} />;
  if (error || !data) return <Alert>{t('analytics.error')}</Alert>;
  const s = data.summary;
  if (!s) return <EmptyState icon={AudioLines} title={t('analytics.quality.none', 'No call quality was measured in this period')} />;
  const title = t('analytics.quality.title', 'Call quality');

  return (
    <div className="u-col u-gap-4">
      <div className="an-person-figures">
        <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.quality.legs', 'Legs')}</span><span className="an-person-figure-value">{s.legs.toLocaleString()}</span></div>
        <div className="an-person-figure"><span className="an-person-figure-label">MES</span><span className="an-person-figure-value"><Badge tone={tone(s.avg_mes)}>{num(s.avg_mes)}</Badge></span></div>
        <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.quality.good', 'Good')}</span><span className="an-person-figure-value u-fg-success">{s.good}</span></div>
        <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.quality.fair', 'Fair')}</span><span className="an-person-figure-value u-fg-warning">{s.fair}</span></div>
        <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.quality.poor', 'Poor')}</span><span className="an-person-figure-value u-fg-danger">{s.poor}</span>
          <span className="an-person-figure-hint">{fmtPct(s.poor_pct)}</span></div>
        <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.quality.jitter', 'Jitter')}</span><span className="an-person-figure-value">{num(s.avg_jitter_ms, ' ms')}</span></div>
        <div className="an-person-figure"><span className="an-person-figure-label">{t('analytics.quality.loss', 'Loss')}</span><span className="an-person-figure-value">{num(s.avg_loss_pct, ' %')}</span></div>
      </div>
      <Card
        icon={view === 'trunks' ? Network : view === 'worst' ? TriangleAlert : Users}
        title={
          <span className="u-inline-row u-gap-1h">
            {title}
            <Tooltip {...kpiTip(t, 'analytics.tip.quality', title, undefined, {
              text: 'Each call leg’s RTP report: MES (0–100, higher is better), jitter, packets lost and round trip. A leg is poor when MES is under 60, loss over 5 % or jitter over 60 ms.',
            })} />
          </span>
        }
        description={rangeLabel(dateRange)}
        actions={<ReportExport report="quality" dateRange={dateRange} />}
      >
        <div className="u-col u-gap-3">
          <Segmented<View> value={view} onChange={setView} label={title} options={[
            { value: 'extensions', label: t('analytics.quality.byExtension', 'By extension') },
            { value: 'trunks', label: t('analytics.quality.byTrunk', 'By trunk') },
            { value: 'worst', label: t('analytics.quality.worst', 'Worst calls') },
          ]} />
          {view === 'extensions' && <Table caption={title} framed density="compact" rowKey={(g) => g.extension} {...extT} />}
          {view === 'trunks' && <Table caption={title} framed density="compact" rowKey={(g) => g.trunk} {...trunkT} empty={<EmptyState size="sm" icon={Network} title={t('analytics.empty', 'No data for this period')} />} />}
          {view === 'worst' && <Table caption={title} framed density="compact" rowKey={(l) => `${l.linkedid}-${l.leg}-${l.channel}`} {...worstT}
                                      empty={<EmptyState size="sm" icon={AudioLines} title={t('analytics.quality.noPoor', 'No poor calls in this period')} />} />}
        </div>
      </Card>
    </div>
  );
}
