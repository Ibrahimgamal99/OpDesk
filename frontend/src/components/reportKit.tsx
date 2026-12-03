import { useMemo, useState } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileSpreadsheet, Loader2, Printer } from 'lucide-react';
import type { DateRange } from './analyticsUtils';
import { analyticsGet, buildDateParams, kpiTip, useAnalyticsFetch } from './analyticsUtils';
import { Badge, Tooltip, type Column } from './ui';
import { downloadWithAuth } from '../lib/download';
import { messageOf } from '../lib/api';
import { useOpenCalls, type CallFilter } from '../lib/callExplore';

/**
 * Shared pieces of the report tabs (People, Traffic, Callers, Quality, Activity, the person
 * page): the report fetch, the CSV / Excel / PDF menu, the Agent / Extension mark, a figure
 * that opens its calls, and sortable table columns with an explanation on the header.
 */

/** GET /api/reports/{key} for the range and any extra filters. */
export function useReport<T>(key: string, dateRange: DateRange, extra: Record<string, string | null | undefined> = {}) {
  const extraKey = JSON.stringify(extra);
  return useAnalyticsFetch<T>(() => {
    const qs = buildDateParams(dateRange.from, dateRange.to);
    for (const [k, v] of Object.entries(extra)) if (v) qs.set(k, v);
    return analyticsGet<T>(`/api/reports/${key}?${qs}`);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dateRange.from, dateRange.to, extraKey]);
}

/** CSV (the first table), Excel (every table) and PDF (the browser's print of this page). */
export function ReportExport({ report, dateRange, params }: {
  report: string; dateRange: DateRange; params?: Record<string, string | null | undefined>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<'csv' | 'xlsx' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (format: 'csv' | 'xlsx') => {
    setBusy(format);
    setError(null);
    try {
      const qs = buildDateParams(dateRange.from, dateRange.to);
      qs.set('format', format);
      for (const [k, v] of Object.entries(params ?? {})) if (v) qs.set(k, v);
      await downloadWithAuth(`/api/reports/${report}/export?${qs}`, `${report}_${dateRange.from}_${dateRange.to}.${format}`);
    } catch (e) {
      setError(messageOf(e, t('analytics.export.failed', 'The download failed. Please try again.')));
    } finally {
      setBusy(null);
    }
  };
  const btn = (format: 'csv' | 'xlsx', icon: React.ReactNode, label: string) => (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => run(format)} disabled={busy !== null} aria-busy={busy === format}>
      {busy === format ? <Loader2 size={14} className="spinner" /> : icon}
      {label}
    </button>
  );
  return (
    <span className="an-export an-export-group u-no-print">
      {btn('csv', <Download size={14} />, 'CSV')}
      {btn('xlsx', <FileSpreadsheet size={14} />, t('analytics.export.excel', 'Excel'))}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.print()} title={t('analytics.export.pdfTitle', 'Print this page or save it as a PDF')}>
        <Printer size={14} />PDF
      </button>
      {error && <span role="alert" className="an-export-error">{error}</span>}
    </span>
  );
}

export type PersonKind = 'agent' | 'extension';

/** Agent (works a queue) or Extension. */
export function KindBadge({ kind }: { kind: PersonKind }) {
  const { t } = useTranslation();
  return kind === 'agent'
    ? <Badge tone="info">{t('analytics.people.agent', 'Agent')}</Badge>
    : <Badge tone="neutral">{t('analytics.people.extension', 'Extension')}</Badge>;
}

/** A figure that opens the calls it counted; plain text where there is nothing to open. */
export function CallsLink({ value, filter, dateRange, className, children }: {
  value: number | null | undefined; filter: CallFilter; dateRange: DateRange; className?: string; children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const open = useOpenCalls();
  const text = children ?? (value === null || value === undefined ? '—' : value.toLocaleString());
  if (!open || !value) return <span className={className}>{text}</span>;
  return (
    <button
      type="button"
      className={`an-figure-link${className ? ` ${className}` : ''}`}
      onClick={(e) => { e.stopPropagation(); open({ from: dateRange.from, to: dateRange.to, ...filter }); }}
      title={t('analytics.explore.open', 'Show these calls')}
    >
      {text}
    </button>
  );
}

/** A column header with its explanation; `label` keeps the text for the phone's stacked cards. */
export function tipHeader(t: ReturnType<typeof useTranslation>['t'], id: string, label: string, text: string, formula?: string) {
  return {
    label,
    header: (
      <span className="u-inline-row u-gap-1">
        {label}
        <Tooltip {...kpiTip(t, `analytics.tip.${id}`, label, undefined, { text, formula })} />
      </span>
    ),
  };
}

export interface SortableColumn<T> extends Column<T> {
  /** The value the column sorts by; no sort when absent. */
  sortValue?: (row: T) => number | string | null | undefined;
}

/** Click a header to sort by it (again to flip); figures sort high to low first. */
export function useSorted<T>(rows: T[], columns: SortableColumn<T>[], initial: { key: string; dir: 'asc' | 'desc' } | null = null) {
  const [sort, setSort] = useState(initial);
  const sorted = useMemo(() => {
    const col = sort && columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const val = col.sortValue;
    const dir = sort!.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      if (va === vb) return 0;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (typeof va === 'string' ? va.localeCompare(String(vb), undefined, { numeric: true }) : va - (vb as number)) * dir;
    });
  }, [rows, columns, sort]);
  const onSort = (key: string) => setSort((s) => {
    const col = columns.find((c) => c.key === key);
    const numeric = col?.align === 'end';
    if (s?.key === key) return { key, dir: s.dir === 'asc' ? 'desc' : 'asc' };
    return { key, dir: numeric ? 'desc' : 'asc' };
  });
  const cols = columns.map((c) => ({ ...c, sortable: !!c.sortValue }));
  return { rows: sorted, sort, onSort, columns: cols };
}

/** A small segmented switch, as the chart/table and traffic views use. */
export function Segmented<V extends string>({ value, options, onChange, label }: {
  value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label: string;
}) {
  return (
    <div className="ui-segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={`btn btn-sm${value === o.value ? ' is-selected' : ''}`}
                aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

/** A name with its extension under it; the number alone when there is no name. */
export function PersonName({ ext, name, onOpen, kind }: { ext: string; name?: string | null; onOpen?: () => void; kind?: PersonKind }) {
  const { t } = useTranslation();
  const title = name && name !== ext ? name : ext;
  return (
    <div className="u-col an-person-name">
      {onOpen
        ? <button type="button" className="an-agent-name an-tl-open" onClick={(e) => { e.stopPropagation(); onOpen(); }}>{title}</button>
        : <span className="u-semibold">{title}</span>}
      {(title !== ext || kind) && (
        <span className="u-fg-muted u-text-xs u-nowrap">
          {title !== ext && <span>{ext}</span>}
          {kind && (
            <span className={`an-kind an-kind-${kind}`}>
              {kind === 'agent' ? t('analytics.people.agent', 'Agent') : t('analytics.people.extension', 'Extension')}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
