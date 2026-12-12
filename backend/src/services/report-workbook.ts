/**
 * A report as an Excel workbook: every table of the chosen reports (services/reports
 * REPORTS) as its own sheet, after a sheet naming the period. Built in the caller's scope.
 */
import ExcelJS from 'exceljs';
import { displayName } from './branding';
import { REPORTS, type ReportParams } from './reports';

/** A worksheet value: dates stay dates, text never reads as a formula. */
function cell(v: unknown): ExcelJS.CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) return v;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Excel's sheet names: at most 31 characters, none of []:*?/\ and unique in the workbook. */
export function sheetName(name: string, taken: Set<string>): string {
  const base = name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Sheet';
  let out = base;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${base.slice(0, 31 - String(i).length - 1)} ${i}`;
  taken.add(out.toLowerCase());
  return out;
}

/** Every chosen report's tables, one sheet each, in the given scope. */
export async function buildWorkbook(
  reports: string[], params: ReportParams, allowedQueues: string[] | null, allowedAgents: string[] | null,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  // The file's Author: the brand name (Settings -> Branding), else OpDesk.
  wb.creator = await displayName();
  const taken = new Set<string>();
  const info = wb.addWorksheet(sheetName('Report', taken));
  info.addRow(['From', params.dateFrom]);
  info.addRow(['To', params.dateTo]);
  info.addRow(['Reports', reports.map((k) => REPORTS[k]?.title ?? k).join(', ')]);
  info.addRow(['Created', new Date()]);
  for (const key of reports) {
    const def = REPORTS[key];
    if (!def) continue;
    const data = await def.build(params, allowedQueues, allowedAgents);
    for (const t of def.tables(data)) {
      const ws = wb.addWorksheet(sheetName(`${def.title} - ${t.sheet}`, taken));
      t.rows.forEach((r, i) => {
        const row = ws.addRow(r.map(cell));
        if (i === 0) row.font = { bold: true };
      });
      ws.columns.forEach((c) => { c.width = 16; });
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
