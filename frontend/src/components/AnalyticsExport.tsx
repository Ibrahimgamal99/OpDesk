import type { DateRange } from './analyticsUtils';
import { buildDateParams } from './analyticsUtils';
import { ExportButtons, type ExportFormat } from './ExportButtons';

/** The reports `GET /api/analytics/export/{report}` can write, one per thing a tab shows. */
export type AnalyticsReport = 'overview' | 'queues' | 'agents' | 'heatmap' | 'trend' | 'extensions';

interface Props {
  report: AnalyticsReport;
  dateRange: DateRange;
  /** Any filters the tab sends to its JSON route besides the date range. */
  params?: Record<string, string>;
  /** Names what the file holds, before the buttons, when a tab offers more than one. */
  label?: string;
  /** Names what the file holds when one tab offers more than one (the tooltip). */
  title?: string;
}

/**
 * One analytics report's export (CSV and Excel): the same rows the tab shows, for the same
 * range and filters, as a file. Drawn by ExportButtons, so it reads like every other export;
 * `label` names what the file holds when a tab offers more than one.
 */
export function AnalyticsExportButton({ report, dateRange, params, label, title }: Props) {
  const url = (format: ExportFormat) => {
    const qs = buildDateParams(dateRange.from, dateRange.to);
    for (const [k, v] of Object.entries(params ?? {})) if (v) qs.set(k, v);
    qs.set('format', format);
    return `/api/analytics/export/${report}?${qs}`;
  };
  return (
    <span className="export-labelled" title={title}>
      {label && <span className="export-label">{label}</span>}
      <ExportButtons href={url} filename={(f) => `${report}_${dateRange.from}_${dateRange.to}.${f}`} />
    </span>
  );
}
