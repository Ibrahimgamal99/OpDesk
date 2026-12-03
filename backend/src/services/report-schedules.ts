/**
 * Scheduled email reports (Analytics -> Reports).
 *
 * A schedule names the reports to include (services/reports REPORTS), the period they cover
 * (the previous day, week or month, month to date, the last 7 or 30 days), when it runs
 * (daily / weekly on a weekday / monthly on a day, at HH:MM) and who receives it. At each run
 * the workbook is built in the OWNER's scope, read again at that moment (a supervisor who
 * lost a group stops sending its figures), and mailed through the local MTA with the
 * workbook attached.
 *
 * The schedule moves on BEFORE the run, so a crash mid-build never sends twice; a run more
 * than six hours late is skipped (the next one comes at the usual time). Shadow mode sends
 * nothing.
 */
import { spawn } from 'child_process';
import ExcelJS from 'exceljs';
import { getLogger } from '../core/logger';
import { dateIso, truthy } from '../core/py';
import { analyticsScope } from '../core/scope';
import { principalFromUserId } from '../core/security';
import { shadowMode } from '../core/shadow';
import { execute, query, queryOne, type Row } from '../db/pool';
import { addDaysYmd } from './analytics';
import { REPORTS, type ReportParams } from './reports';

const log = getLogger('services.report-schedules');

export const FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export const PERIODS = ['previous_day', 'previous_week', 'previous_month', 'month_to_date', 'last_7_days', 'last_30_days'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export type Period = (typeof PERIODS)[number];

/** A run this late is skipped. */
export const LATE_SKIP_SECS = 6 * 3600;
const MAX_RECIPIENTS = 20;
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export interface Schedule {
  id: number;
  name: string;
  owner_user_id: number;
  enabled: boolean;
  reports: string[];
  frequency: Frequency;
  run_time: string;
  weekday: number | null;
  monthday: number | null;
  period: Period;
  recipients: string[];
  next_run_at: Date | null;
  last_run_at: Date | null;
  last_status: string | null;
  last_error: string | null;
}

const ymd = (d: Date) => dateIso(d);

/** The dates a period covers, seen from `now` (weeks start on Monday). */
export function periodRange(period: Period, now: Date): [string, string] {
  const today = ymd(now);
  const yesterday = addDaysYmd(today, -1);
  switch (period) {
    case 'previous_day': return [yesterday, yesterday];
    case 'previous_week': {
      const monday = addDaysYmd(today, -((now.getDay() + 6) % 7));
      return [addDaysYmd(monday, -7), addDaysYmd(monday, -1)];
    }
    case 'previous_month': {
      const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const last = new Date(now.getFullYear(), now.getMonth(), 0);
      return [ymd(first), ymd(last)];
    }
    case 'month_to_date': return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), today];
    case 'last_7_days': return [addDaysYmd(today, -6), today];
    case 'last_30_days': return [addDaysYmd(today, -29), today];
  }
}

/**
 * The next time after `after` a schedule runs. weekday: 0 = Sunday .. 6 = Saturday; a monthly
 * day past the month's end runs on its last day.
 */
export function nextRunAfter(s: Pick<Schedule, 'frequency' | 'run_time' | 'weekday' | 'monthday'>, after: Date): Date {
  const [h, m] = s.run_time.split(':').map(Number);
  const at = (y: number, mo: number, d: number) => new Date(y, mo, d, h, m, 0, 0);
  if (s.frequency === 'daily') {
    const t = at(after.getFullYear(), after.getMonth(), after.getDate());
    return t > after ? t : at(after.getFullYear(), after.getMonth(), after.getDate() + 1);
  }
  if (s.frequency === 'weekly') {
    const wd = s.weekday ?? 1;
    for (let i = 0; i <= 7; i++) {
      const t = at(after.getFullYear(), after.getMonth(), after.getDate() + i);
      if (t.getDay() === wd && t > after) return t;
    }
  }
  const md = s.monthday ?? 1;
  for (let i = 0; i <= 2; i++) {
    const y = after.getFullYear();
    const mo = after.getMonth() + i;
    const lastDay = new Date(y, mo + 1, 0).getDate();
    const t = at(y, mo, Math.min(md, lastDay));
    if (t > after) return t;
  }
  return at(after.getFullYear(), after.getMonth() + 1, 1);
}

/** Recipients from text or a list: trimmed, de-duplicated, every one an address. */
export function parseRecipients(v: unknown): string[] {
  const list = (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,;]+/))
    .map((x) => x.trim()).filter(Boolean);
  const out = [...new Set(list.map((x) => x.toLowerCase()))];
  const bad = out.find((x) => !EMAIL_RE.test(x));
  if (bad) throw new Error(`Not an email address: ${bad}`);
  if (!out.length) throw new Error('Add at least one recipient');
  if (out.length > MAX_RECIPIENTS) throw new Error(`At most ${MAX_RECIPIENTS} recipients`);
  return out;
}

export function rowToSchedule(r: Row): Schedule {
  return {
    id: Number(r.id),
    name: String(r.name),
    owner_user_id: Number(r.owner_user_id),
    enabled: !!r.enabled,
    reports: String(r.reports ?? '').split(',').filter((k) => k in REPORTS),
    frequency: (FREQUENCIES as readonly string[]).includes(r.frequency) ? r.frequency : 'weekly',
    run_time: /^\d{2}:\d{2}$/.test(String(r.run_time)) ? String(r.run_time) : '07:00',
    weekday: r.weekday === null || r.weekday === undefined ? null : Number(r.weekday),
    monthday: r.monthday === null || r.monthday === undefined ? null : Number(r.monthday),
    period: (PERIODS as readonly string[]).includes(r.period) ? r.period : 'previous_week',
    recipients: String(r.recipients ?? '').split(',').filter(Boolean),
    next_run_at: r.next_run_at ?? null,
    last_run_at: r.last_run_at ?? null,
    last_status: r.last_status ?? null,
    last_error: r.last_error ?? null,
  };
}

// ---------------------------------------------------------------------------
// The workbook
// ---------------------------------------------------------------------------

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
  wb.creator = 'OpDesk';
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

// ---------------------------------------------------------------------------
// Mail through the local MTA
// ---------------------------------------------------------------------------

const b64Lines = (buf: Buffer) => buf.toString('base64').replace(/.{1,76}/g, '$&\r\n');
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

/** A multipart/mixed message: a plain-text body and one attachment. */
export function mimeMessage(o: { from: string; to: string[]; subject: string; text: string; filename: string; attachment: Buffer; contentType: string }): string {
  const boundary = `opdesk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return [
    `From: ${o.from}`,
    `To: ${o.to.join(', ')}`,
    `Subject: ${encodeHeader(o.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64Lines(Buffer.from(o.text, 'utf8')),
    `--${boundary}`,
    `Content-Type: ${o.contentType}; name="${o.filename}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${o.filename}"`,
    '',
    b64Lines(o.attachment),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/** Hands a message to sendmail (-t reads the recipients from the headers). */
export function sendMail(message: string, sendmailPath = process.env.OPDESK_SENDMAIL || '/usr/sbin/sendmail'): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(sendmailPath, ['-t', '-oi'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += String(d); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`sendmail exited ${code}: ${err.trim().slice(0, 200)}`))));
    p.stdin.end(message);
  });
}

// ---------------------------------------------------------------------------
// Running a schedule
// ---------------------------------------------------------------------------

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Builds and mails one schedule now. Returns the run's period and the file size. */
export async function runSchedule(s: Schedule, trigger: 'schedule' | 'manual', now = new Date()): Promise<Row> {
  const [from, to] = periodRange(s.period, now);
  const run = await execute(
    'INSERT INTO report_runs (schedule_id, trigger_kind, status, period_from, period_to, recipients) VALUES (?, ?, ?, ?, ?, ?)',
    [s.id, trigger, 'running', from, to, s.recipients.join(',')],
  );
  const runId = run.insertId;
  try {
    const owner = await principalFromUserId(s.owner_user_id);
    if (!owner) throw new Error('The schedule owner is no longer an active user');
    const [queues, agents] = analyticsScope(owner);
    const buf = await buildWorkbook(s.reports, { dateFrom: from, dateTo: to }, queues, agents);
    const filename = `${s.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || 'report'}_${from}_${to}.xlsx`;
    const span = from === to ? from : `${from} to ${to}`;
    await sendMail(mimeMessage({
      from: process.env.OPDESK_MAIL_FROM || 'OpDesk <opdesk@localhost>',
      to: s.recipients,
      subject: `${s.name}: ${span}`,
      text: `${s.name}\n\nThe attached workbook has ${s.reports.map((k) => REPORTS[k]?.title ?? k).join(', ')} for ${span}.\n\nYou receive this because you are on the list of a scheduled OpDesk report. Its owner can change or stop it in Analytics -> Reports.\n`,
      filename,
      attachment: buf,
      contentType: XLSX_TYPE,
    }));
    await execute('UPDATE report_runs SET status = ?, file_size = ?, finished_at = NOW() WHERE id = ?', ['sent', buf.length, runId]);
    await execute('UPDATE report_schedules SET last_run_at = NOW(), last_status = ?, last_error = NULL WHERE id = ?', ['sent', s.id]);
    return { run_id: runId, period_from: from, period_to: to, file_size: buf.length, status: 'sent' };
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await execute('UPDATE report_runs SET status = ?, error = ?, finished_at = NOW() WHERE id = ?', ['failed', msg, runId]).catch(() => undefined);
    await execute('UPDATE report_schedules SET last_run_at = NOW(), last_status = ?, last_error = ? WHERE id = ?', ['failed', msg, s.id]).catch(() => undefined);
    throw e;
  }
}

/** One pass: every enabled schedule that is due moves on, then runs. */
export async function schedulerTick(now = new Date()): Promise<number> {
  if (shadowMode()) return 0;
  const due = await query('SELECT * FROM report_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?', [now]);
  let ran = 0;
  for (const r of due) {
    const s = rowToSchedule(r);
    const next = nextRunAfter(s, now);
    const moved = await execute('UPDATE report_schedules SET next_run_at = ? WHERE id = ? AND next_run_at = ?', [next, s.id, r.next_run_at]);
    if (!moved.affectedRows) continue; // another pass took it
    const late = (now.getTime() - new Date(r.next_run_at).getTime()) / 1000;
    if (late > LATE_SKIP_SECS) {
      log.info('Report schedule %s skipped: %ss late', s.id, Math.round(late));
      continue;
    }
    try {
      await runSchedule(s, 'schedule', now);
      ran += 1;
    } catch (e) {
      log.warning('Report schedule %s failed: %s', s.id, e);
    }
  }
  return ran;
}

let timer: NodeJS.Timeout | null = null;

/** Checks for due schedules every minute (not in shadow mode). */
export function startReportScheduler(): void {
  if (timer || shadowMode()) return;
  let running = false;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    schedulerTick().catch((e) => log.warning('report scheduler: %s', e)).finally(() => { running = false; });
  }, 60_000);
  timer.unref?.();
}

export function stopReportScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function getSchedule(id: number): Promise<Schedule | null> {
  const r = await queryOne('SELECT * FROM report_schedules WHERE id = ?', [id]);
  return r ? rowToSchedule(r) : null;
}

export function truthyFlag(v: unknown): boolean {
  return truthy(v) && v !== '0' && v !== 'false';
}
