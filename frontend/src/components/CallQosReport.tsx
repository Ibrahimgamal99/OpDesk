import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AdvancedSection } from './ui';
import { fmtTimer } from '../lib/format';
import type { QosGrade, QosLane, QosLegReport, QosReport } from '../lib/asteriskQos';
import { gradeDelay, gradeJitter, gradeLoss, gradeMes } from '../lib/asteriskQos';
/** A PJSIP channel's endpoint: PJSIP/1014-00000c76 -> "1014", PJSIP/carrier-00000c77 -> "carrier". */
function pjsipEndpointOf(channel: string | null | undefined): string | null {
  const m = channel ? /^PJSIP\/(.+)-[0-9a-f]{8}$/i.exec(channel) : null;
  return m ? m[1] : null;
}

/** A grade's text colour: the u-fg-* utilities, never an inline colour. */
const GRADE_FG: Record<QosGrade, string> = { good: 'u-fg-success', fair: 'u-fg-warning', poor: 'u-fg-danger', none: 'u-fg-muted' };

const ms = (v: number | null) => (v === null ? '—' : v.toFixed(1));

/**
 * One lane of the path: its grade word (matching its colour) and the share of audio lost,
 * e.g. "Clean · 0% lost", "Fair · 3.7% lost".
 */
function Lane({ lane, arrow, direction, t }: { lane: QosLane | null; arrow: '→' | '←'; direction: string; t: TFunction }) {
  const grade = lane?.grade ?? 'none';
  const word = grade === 'good' ? t('callLog.qr.clean') : t(`callLog.qr.grade.${grade}`);
  const loss = lane?.lossPct ?? null;
  const text = !lane
    ? t('callLog.qr.notRecorded')
    : grade === 'none'
      ? t('callLog.qr.notMeasured')
      : loss === null
        ? word
        : `${word} · ${t('callLog.qr.lost', { pct: loss === 0 ? '0' : loss.toFixed(1) })}`;
  return (
    <div className={`cl-qr-lane is-${grade}`}>
      <span className="ui-visually-hidden">{direction}: </span>
      <span aria-hidden className="cl-qr-arrow u-flip-rtl">{arrow}</span> {text}
    </div>
  );
}

interface CallQosReportProps {
  report: QosReport;
  extension: string | null;
  agentName: string | null;
  customerNumber: string | null;
  /** The call's talk time, used for a leg whose own connected time was not recorded. */
  talkSeconds: number | null;
}

type Cell = { text: string; grade?: QosGrade };
type Row = { label: string; cell: (l: QosLegReport) => Cell };

/**
 * Call History → Call quality: the call as the Agent ⇄ PBX ⇄ Customer path, each direction of
 * each hop coloured by its worst check, then a 3CX-style per-leg report under Technical details.
 */
export function CallQosReport({ report, extension, agentName, customerNumber, talkSeconds }: CallQosReportProps) {
  const { t } = useTranslation();
  const r = report;
  const customer = r.caller || customerNumber || t('callLog.qos.customer');
  // "Some breakups" only when a lane is not good; a call whose only issue is delay says so.
  const verdictKey = r.overall === 'none' ? 'none'
    : r.lanesGrade === 'good' || r.lanesGrade === 'none' ? (r.overall === 'good' ? 'good' : 'delay')
      : r.lanesGrade;
  const verdict = t(`callLog.qr.verdict.${verdictKey}`);
  // The one line on top: what people heard · where it went wrong · the delay.
  const headline = [
    verdict,
    r.where ? t(`callLog.qr.whereShort.${r.where}`) : null,
    r.oneWayDelayMs === null ? null : t('callLog.qr.delayMs', { ms: Math.round(r.oneWayDelayMs) }),
  ].filter(Boolean).join(' · ');
  const legs: { key: string; title: string; leg: QosLegReport | null }[] = r.kind === 'single'
    ? [{ key: 'single', title: t('callLog.qr.colCall'), leg: r.single }]
    : [{ key: 'agent', title: t('callLog.qr.colAgent'), leg: r.agent }, { key: 'customer', title: t('callLog.qr.colCustomer'), leg: r.customer }];

  /** A value with its grade word when it is not good: colour is never the only signal. */
  const graded = (text: string, grade: QosGrade): Cell =>
    ({ text: grade === 'fair' || grade === 'poor' ? `${text} · ${t(`callLog.qr.grade.${grade}`)}` : text, grade });

  const plainRows: Row[] = [
    { label: t('callLog.qr.name'), cell: l => ({ text: l === r.customer ? [customer, pjsipEndpointOf(l.channel)].filter(Boolean).join(' · ')
      : l === r.agent ? [l.extension ?? extension, agentName].filter(Boolean).join(' · ') : '—' }) },
    { label: t('callLog.qr.duration'), cell: l => {
      const secs = l.connectedSeconds ?? talkSeconds;
      return { text: secs === null ? '—' : fmtTimer(secs) };
    } },
    { label: t('callLog.qr.codec'), cell: l => ({ text: l.codec ?? '—' }) },
    { label: t('callLog.qr.rtt'), cell: l => graded(ms(l.qos.rttMs), gradeDelay(l.qos.rttMs === null ? null : l.qos.rttMs / 2)) },
    { label: t('callLog.qr.mediaAddr'), cell: l => ({ text: l.mediaAddr ?? '—' }) },
    { label: t('callLog.qr.signalAddr'), cell: l => ({ text: l.signalAddr ?? '—' }) },
  ];
  const laneRows = (pickLane: (l: QosLegReport) => QosLane): Row[] => [
    { label: t('callLog.qr.score'), cell: l => {
      const ln = pickLane(l);
      const g = gradeMes(ln.mes);
      return { text: ln.mes === null ? '—' : `${ln.mes.toFixed(1)} · ${t(`callLog.qr.grade.${g}`)}`, grade: g };
    } },
    { label: t('callLog.qr.loss'), cell: l => {
      const ln = pickLane(l);
      return graded(ln.lossPct === null ? '—' : ln.lossPct.toFixed(2), gradeLoss(ln.lossPct));
    } },
    { label: t('callLog.qr.packets'), cell: l => ({ text: pickLane(l).packets?.toLocaleString() ?? '—' }) },
    { label: t('callLog.qr.jitter'), cell: l => {
      const ln = pickLane(l);
      return graded(ms(ln.jitterMs), gradeJitter(ln.jitterMs));
    } },
  ];
  const groups = [
    { key: 'from', title: t('callLog.qr.fromPbx'), rows: laneRows(l => l.fromPbx) },
    { key: 'to', title: t('callLog.qr.toPbx'), rows: laneRows(l => l.toPbx) },
  ];

  const cells = (row: Row) => legs.map(c => {
    if (!c.leg) return <td key={c.key} className="u-fg-muted">{t('callLog.qr.notRecorded')}</td>;
    const v = row.cell(c.leg);
    return <td key={c.key} className={v.grade ? GRADE_FG[v.grade] : undefined}><bdi dir="ltr">{v.text}</bdi></td>;
  });

  return (
    <div className="cl-qr">
      <div className={`cl-qr-verdict is-${r.overall}`}>
        <span className="cl-qr-dot" aria-hidden />
        <span>{headline}</span>
      </div>

      <div className={`cl-qr-path${r.kind === 'single' ? ' is-single' : ''}`}>
        {r.kind === 'single' ? (<>
          <div className="cl-qr-node">{t('callLog.qr.nodeCall')}</div>
          <div className="cl-qr-seg">
            <Lane lane={r.single?.toPbx ?? null} arrow="→" direction={t('callLog.qr.dir.toPbx')} t={t} />
            <Lane lane={r.single?.fromPbx ?? null} arrow="←" direction={t('callLog.qr.dir.fromPbx')} t={t} />
          </div>
          <div className="cl-qr-node">PBX</div>
        </>) : (<>
          <div className="cl-qr-node">{t('callLog.qos.agent')}<small>{extension ?? '—'}</small></div>
          <div className="cl-qr-seg">
            <Lane lane={r.agent?.toPbx ?? null} arrow="→" direction={t('callLog.qr.dir.agentToPbx')} t={t} />
            <Lane lane={r.agent?.fromPbx ?? null} arrow="←" direction={t('callLog.qr.dir.pbxToAgent')} t={t} />
          </div>
          <div className="cl-qr-node">PBX</div>
          <div className="cl-qr-seg">
            <Lane lane={r.customer?.fromPbx ?? null} arrow="→" direction={t('callLog.qr.dir.pbxToCustomer')} t={t} />
            <Lane lane={r.customer?.toPbx ?? null} arrow="←" direction={t('callLog.qr.dir.customerToPbx')} t={t} />
          </div>
          <div className="cl-qr-node">{t('callLog.qos.customer')}<small>{pjsipEndpointOf(r.customer?.channel) ?? t('callLog.qr.carrier')}</small></div>
        </>)}
      </div>
      <p className="cl-qr-legend">{r.kind === 'single' ? t('callLog.qr.legendSingle') : t('callLog.qr.legend')}</p>

      {r.kind === 'single' && <p className="cl-qr-legend">{t('callLog.qr.singleNote')}</p>}

      <AdvancedSection label={t('callLog.qr.technical')}>
        <dl className="cl-qr-meta">
          <dt>{t('callLog.qr.summary')}</dt>
          <dd>{r.kind === 'legs' && r.where ? t(`callLog.qr.where.${r.where}`) : r.overall === 'good' ? t('callLog.qr.noProblems') : verdict}</dd>
          <dt>{t('callLog.qr.mode')}</dt>
          <dd>{r.mode ? t(`callLog.qr.modes.${r.mode}`) : t('callLog.qr.modes.unknown')}</dd>
          <dt>{t('callLog.qr.overall')}</dt>
          <dd className={GRADE_FG[r.overall]}>{verdict}</dd>
        </dl>
        <div className="cl-qr-table" tabIndex={0} role="region" aria-label={t('callLog.qr.technical')}>
          <table>
            <thead>
              <tr><td colSpan={2} />{legs.map(c => <th key={c.key} scope="col">{c.title}</th>)}</tr>
            </thead>
            <tbody>
              {plainRows.map(row => (
                <tr key={row.label}><th scope="row" colSpan={2}>{row.label}</th>{cells(row)}</tr>
              ))}
            </tbody>
            {groups.map(g => (
              <tbody key={g.key}>
                {g.rows.map((row, i) => (
                  <tr key={row.label}>
                    {i === 0 && <th scope="rowgroup" rowSpan={g.rows.length} className="cl-qr-group">{g.title}</th>}
                    <th scope="row">{row.label}</th>
                    {cells(row)}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </AdvancedSection>
    </div>
  );
}
