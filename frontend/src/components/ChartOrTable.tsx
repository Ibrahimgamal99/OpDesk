import { useState } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, Table2 } from 'lucide-react';
import { Table, type Column } from './ui';

/**
 * A chart that can be read as a table: one Chart | Table switch for every analytics chart.
 *
 * The caller hands over the chart and the same numbers as table rows; the switch sits at the
 * end of a header row (beside `title`, when given) and swaps one for the other. The table is
 * ui/Table, so it stacks into cards on a phone like every other table. The choice is
 * remembered per chart in this browser (keyed by `id`).
 */
export interface ChartOrTableProps<T> {
  /** Names the switch and captions the table. Translated at the call site. */
  label: string;
  /** Names the chart for remembering the reader's choice. */
  id: string;
  chart: React.ReactNode;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T, index: number) => string | number;
  /** A heading on the switch's row. */
  title?: React.ReactNode;
}

type View = 'chart' | 'table';
const STORAGE_PREFIX = 'opdesk.chartView.';

function readView(key: string): View | null {
  try {
    const v = localStorage.getItem(key);
    return v === 'chart' || v === 'table' ? v : null;
  } catch {
    return null;
  }
}

export function ChartOrTable<T>({ label, id, chart, columns, rows, rowKey, title }: ChartOrTableProps<T>) {
  const { t } = useTranslation();
  const key = `${STORAGE_PREFIX}${id}`;
  const [view, setViewState] = useState<View>(() => readView(key) ?? 'chart');
  const setView = (v: View) => {
    setViewState(v);
    try { localStorage.setItem(key, v); } catch { /* remembered for this screen only */ }
  };
  const option = (v: View, text: string, icon: React.ReactNode) => (
    <button type="button" className={`btn btn-sm${view === v ? ' is-selected' : ''}`} aria-pressed={view === v} onClick={() => setView(v)}>
      {icon}{text}
    </button>
  );
  return (
    <div className="u-col u-gap-2">
      <div className="u-row u-between u-gap-2">
        {title ?? <span />}
        <div className="ui-segmented" role="group" aria-label={t('common.viewAs', { name: label, defaultValue: 'Show {{name}} as' })}>
          {option('chart', t('common.chart', 'Chart'), <BarChart3 size={13} />)}
          {option('table', t('common.table', 'Table'), <Table2 size={13} />)}
        </div>
      </div>
      {view === 'chart' ? chart : <Table columns={columns} rows={rows} rowKey={rowKey} caption={label} framed stickyHeader />}
    </div>
  );
}

/**
 * Columns for a chart's own rows: the category (the x-axis) first, then one figure column per
 * series, each end-aligned.
 */
export function seriesColumns<T>(
  category: { key: string; header: string; cell?: (row: T) => React.ReactNode },
  series: { key: string; header: string; value: (row: T) => number | null | undefined; format?: (v: number) => string }[],
): Column<T>[] {
  return [
    {
      key: category.key, header: category.header, primary: true,
      cell: category.cell ?? ((r) => String((r as Record<string, unknown>)[category.key] ?? '')),
    },
    ...series.map<Column<T>>((s) => ({
      key: s.key, header: s.header, align: 'end', className: 'u-mono',
      cell: (r) => {
        const v = s.value(r);
        if (v === null || v === undefined || Number.isNaN(v)) return '—';
        return s.format ? s.format(v) : v.toLocaleString();
      },
    })),
  ];
}
