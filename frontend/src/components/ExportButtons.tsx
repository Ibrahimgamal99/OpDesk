import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileSpreadsheet, Loader2, Printer } from 'lucide-react';
import { downloadWithAuth } from '../lib/download';
import { messageOf } from '../lib/api';

export type ExportFormat = 'csv' | 'xlsx';

/**
 * Fetches one authenticated export and saves it: which one is in flight (`busy`, by the key
 * the caller names it with) and whether the last one failed. The exports sit behind the
 * Authorization header, so the file is fetched with the session and saved from a blob.
 */
export function useFileExport<K extends string = ExportFormat>() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<K | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: K, url: string, filename: string) => {
    setBusy(key);
    setError(null);
    try {
      await downloadWithAuth(url, filename);
    } catch (e) {
      setError(messageOf(e, t('analytics.export.failed', 'The download failed. Please try again.')));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

interface ExportButtonsProps {
  /** The export URL for a format (date range and filters already in its query). */
  href: (format: ExportFormat) => string;
  /** The fallback file name; the server's Content-Disposition wins. */
  filename: (format: ExportFormat) => string;
  /** The formats this export offers; CSV and Excel by default. */
  formats?: ExportFormat[];
  /** Adds "PDF": the browser's print of the page (the print stylesheet keeps the report only). */
  print?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md';
}

/**
 * The export buttons every list and report offers: one per format, the pressed one saying
 * "Exporting…" until the file is handed over, and a short note beside them when it fails.
 * One component, so every page words, orders and spaces its exports the same.
 */
export function ExportButtons({ href, filename, formats = ['csv', 'xlsx'], print, disabled, size = 'sm' }: ExportButtonsProps) {
  const { t } = useTranslation();
  const { busy, error, run } = useFileExport();
  const cls = `btn btn-ghost${size === 'sm' ? ' btn-sm' : ''}`;
  const label: Record<ExportFormat, string> = { csv: t('export.csv', 'CSV'), xlsx: t('export.excel', 'Excel') };
  const icon: Record<ExportFormat, React.ReactNode> = { csv: <Download size={14} />, xlsx: <FileSpreadsheet size={14} /> };
  return (
    <span className="export-buttons u-no-print">
      {formats.map((f) => (
        <button key={f} type="button" className={cls} disabled={disabled || busy !== null} aria-busy={busy === f}
                onClick={() => void run(f, href(f), filename(f))}
                title={t('export.download', { format: label[f], defaultValue: 'Download as {{format}}' })}>
          {busy === f ? <Loader2 size={14} className="spinner" /> : icon[f]}
          {busy === f ? t('common.exporting', 'Exporting…') : label[f]}
        </button>
      ))}
      {print && (
        <button type="button" className={cls} onClick={() => window.print()} title={t('analytics.export.pdfTitle', 'Print this page or save it as a PDF')}>
          <Printer size={14} />PDF
        </button>
      )}
      {error && <span role="alert" className="export-buttons-error">{error}</span>}
    </span>
  );
}
