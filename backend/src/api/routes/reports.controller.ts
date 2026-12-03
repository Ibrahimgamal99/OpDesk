/**
 * Reports beyond the analytics overview (services/reports): People, one person's page,
 * distribution, service level, callers, trunks, transfers, call quality, activity and queue
 * intervals, each as JSON and as a CSV / Excel file; and the scheduled email reports.
 *
 * Every report is read in the caller's analytics scope (core/scope analyticsScope): a
 * supervisor sees their groups' queues and extensions, an agent has no access.
 */
import { Readable } from 'stream';
import { Controller, Req } from '@nestjs/common';
import type { Request } from 'express';
import { getLogger } from '../../core/logger';
import { analyticsScope } from '../../core/scope';
import { execute, query, type Row } from '../../db/pool';
import * as reports from '../../services/reports';
import * as sched from '../../services/report-schedules';
import { HttpError } from '../http-error';
import { csvResponse, StreamResponse } from '../respond';
import { Auth, Delete, Get, Post, principal } from '../routing';
import { JsonObject, parseBody, qStr, QueryParams, v } from '../validation';

const log = getLogger('api.routes.reports');

async function guarded<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    log.error('%s error: %s', what, e);
    throw new HttpError(500, 'Internal server error');
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOD_RE = /^\d{1,2}:\d{2}$/;

function params(req: Request): reports.ReportParams {
  const q = req.query as QueryParams;
  const date = (k: string) => {
    const s = qStr(q, k, null);
    if (s && !DATE_RE.test(s)) throw new HttpError(400, `${k} must be YYYY-MM-DD`);
    return s;
  };
  const tod = (k: string) => {
    const s = qStr(q, k, null);
    if (s && !TOD_RE.test(s)) throw new HttpError(400, `${k} must be HH:MM`);
    return s;
  };
  const queue = qStr(q, 'queue', null);
  if (queue && !/^\d{1,20}$/.test(queue)) throw new HttpError(400, 'queue must be a queue number');
  const did = (qStr(q, 'did', null) ?? '').trim() || null;
  if (did && !/^\+?[\d*#]{1,32}$/.test(did)) throw new HttpError(400, 'did must be a phone number');
  return { dateFrom: date('date_from'), dateTo: date('date_to'), by: qStr(q, 'by', null), todFrom: tod('tod_from'), todTo: tod('tod_to'), queue, did };
}

function reportDef(req: Request): [string, reports.ReportDef] {
  const key = String(req.params.report ?? '');
  const def = reports.REPORTS[key];
  if (!def) throw new HttpError(404, 'Unknown report');
  return [key, def];
}

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Who may manage a schedule: its owner, or an admin. */
function canManage(req: Request, s: sched.Schedule): boolean {
  const p = principal(req);
  return p.role === 'admin' || (p.id !== null && p.id === s.owner_user_id);
}

const scheduleBody = v.dict();

function readSchedule(body: JsonObject, partial: boolean): Row {
  const out: Row = {};
  const has = (k: string) => k in body;
  if (!partial || has('name')) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 100) throw new HttpError(400, 'name is required (at most 100 characters)');
    out.name = name;
  }
  if (!partial || has('reports')) {
    const list = Array.isArray(body.reports) ? body.reports.map(String) : [];
    const keys = [...new Set(list)].filter((k) => k in reports.REPORTS);
    if (!keys.length || keys.length !== list.length) throw new HttpError(400, `reports must be some of: ${reports.REPORT_KEYS.join(', ')}`);
    out.reports = keys.join(',');
  }
  if (!partial || has('frequency')) {
    if (!(sched.FREQUENCIES as readonly string[]).includes(String(body.frequency))) throw new HttpError(400, 'frequency must be daily, weekly or monthly');
    out.frequency = String(body.frequency);
  }
  if (!partial || has('run_time')) {
    const t = String(body.run_time ?? '');
    const m = /^(\d{2}):(\d{2})$/.exec(t);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new HttpError(400, 'run_time must be HH:MM');
    out.run_time = t;
  }
  if (has('weekday')) {
    const w = body.weekday === null ? null : Number(body.weekday);
    if (w !== null && !(Number.isInteger(w) && w >= 0 && w <= 6)) throw new HttpError(400, 'weekday must be 0 (Sunday) to 6');
    out.weekday = w;
  }
  if (has('monthday')) {
    const d = body.monthday === null ? null : Number(body.monthday);
    if (d !== null && !(Number.isInteger(d) && d >= 1 && d <= 31)) throw new HttpError(400, 'monthday must be 1 to 31');
    out.monthday = d;
  }
  if (!partial || has('period')) {
    if (!(sched.PERIODS as readonly string[]).includes(String(body.period))) throw new HttpError(400, `period must be one of: ${sched.PERIODS.join(', ')}`);
    out.period = String(body.period);
  }
  if (!partial || has('recipients')) {
    try {
      out.recipients = sched.parseRecipients(body.recipients).join(',');
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }
  if (has('enabled')) out.enabled = body.enabled === true || body.enabled === 1 || body.enabled === '1' ? 1 : 0;
  return out;
}

@Controller()
export class ReportsController {
  /** One person's page: their People row, by hour and day, activity, queues and call quality. */
  @Get('/api/reports/person/:ext')
  @Auth({ scope: 'analytics:read' })
  async person(@Req() req: Request) {
    const ext = String(req.params.ext ?? '');
    if (!/^\d{1,20}$/.test(ext)) throw new HttpError(400, 'Not an extension');
    const [queues, agents] = analyticsScope(principal(req));
    if (agents !== null && !agents.map(String).includes(ext)) throw new HttpError(403, 'This extension is outside your scope');
    const p = params(req);
    return guarded('person report', async () => {
      const data = await reports.computePerson(ext, p.dateFrom, p.dateTo, queues);
      if (!data) throw new HttpError(404, 'No such extension');
      return data;
    });
  }

  @Get('/api/reports/:report')
  @Auth({ scope: 'analytics:read' })
  async report(@Req() req: Request) {
    const [key, def] = reportDef(req);
    const [queues, agents] = analyticsScope(principal(req));
    const p = params(req);
    return guarded(`${key} report`, () => def.build(p, queues, agents));
  }

  /** The report as a file: every table as a sheet of one workbook, or the first table as CSV. */
  @Get('/api/reports/:report/export')
  @Auth({ scope: 'analytics:read' })
  async export(@Req() req: Request) {
    const [key, def] = reportDef(req);
    const [queues, agents] = analyticsScope(principal(req));
    const p = params(req);
    const format = (qStr(req.query as QueryParams, 'format', 'csv') ?? 'csv').toLowerCase();
    return guarded(`${key} export`, async () => {
      const base = `${key}_${p.dateFrom || 'all'}_${p.dateTo || 'all'}`;
      if (format === 'xlsx') {
        const buf = await sched.buildWorkbook([key], p, queues, agents);
        return new StreamResponse(Readable.from([buf]), {
          contentType: XLSX_TYPE, headers: { 'Content-Disposition': `attachment; filename="${base}.xlsx"` },
        });
      }
      const data = await def.build(p, queues, agents);
      const first = def.tables(data)[0]?.rows ?? [[]];
      return csvResponse(`${base}.csv`, first[0] as string[], first.slice(1));
    });
  }

  // -------------------------------------------------------------------------
  // Scheduled email reports
  // -------------------------------------------------------------------------

  /** The caller's schedules (an admin sees everyone's), newest first. */
  @Get('/api/report-schedules')
  @Auth('user')
  async listSchedules(@Req() req: Request) {
    const p = principal(req);
    analyticsScope(p);
    return guarded('report schedules', async () => {
      const rows = p.role === 'admin'
        ? await query('SELECT s.*, u.username AS owner_name FROM report_schedules s LEFT JOIN users u ON u.id = s.owner_user_id ORDER BY s.id DESC')
        : await query('SELECT s.*, u.username AS owner_name FROM report_schedules s LEFT JOIN users u ON u.id = s.owner_user_id WHERE s.owner_user_id = ? ORDER BY s.id DESC', [p.id]);
      return {
        schedules: rows.map((r) => ({ ...sched.rowToSchedule(r), owner_name: r.owner_name ?? null })),
        reports: reports.REPORT_KEYS.map((k) => ({ key: k, title: reports.REPORTS[k].title })),
        periods: sched.PERIODS,
      };
    });
  }

  @Post('/api/report-schedules')
  @Auth('user')
  async createSchedule(@Req() req: Request) {
    const p = principal(req);
    analyticsScope(p);
    if (p.id === null) throw new HttpError(403, 'Only a signed-in user can own a schedule');
    const s = readSchedule(parseBody(scheduleBody, req.body), false);
    return guarded('report schedule create', async () => {
      const draft = { frequency: s.frequency, run_time: s.run_time, weekday: s.weekday ?? 1, monthday: s.monthday ?? 1 } as sched.Schedule;
      const next = sched.nextRunAfter(draft, new Date());
      const res = await execute(
        `INSERT INTO report_schedules (name, owner_user_id, enabled, reports, frequency, run_time, weekday, monthday, period, recipients, next_run_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [s.name, p.id, s.enabled ?? 1, s.reports, s.frequency, s.run_time, draft.weekday, draft.monthday, s.period, s.recipients, next],
      );
      return sched.getSchedule(res.insertId);
    });
  }

  @Post('/api/report-schedules/:id')
  @Auth('user')
  async updateSchedule(@Req() req: Request) {
    const id = Number(req.params.id);
    const cur = await sched.getSchedule(id);
    if (!cur || !canManage(req, cur)) throw new HttpError(404, 'No such schedule');
    const s = readSchedule(parseBody(scheduleBody, req.body), true);
    return guarded('report schedule update', async () => {
      const merged = { ...cur, ...s } as sched.Schedule;
      const next = sched.nextRunAfter(merged, new Date());
      const cols = Object.keys(s);
      await execute(
        `UPDATE report_schedules SET ${[...cols.map((c) => `${c} = ?`), 'next_run_at = ?'].join(', ')} WHERE id = ?`,
        [...cols.map((c) => s[c]), next, id],
      );
      return sched.getSchedule(id);
    });
  }

  @Delete('/api/report-schedules/:id')
  @Auth('user')
  async deleteSchedule(@Req() req: Request) {
    const id = Number(req.params.id);
    const cur = await sched.getSchedule(id);
    if (!cur || !canManage(req, cur)) throw new HttpError(404, 'No such schedule');
    return guarded('report schedule delete', async () => {
      await execute('DELETE FROM report_runs WHERE schedule_id = ?', [id]);
      await execute('DELETE FROM report_schedules WHERE id = ?', [id]);
      return { ok: true };
    });
  }

  /** Sends the schedule now (its usual time is unchanged). */
  @Post('/api/report-schedules/:id/run')
  @Auth('user')
  async runSchedule(@Req() req: Request) {
    const id = Number(req.params.id);
    const cur = await sched.getSchedule(id);
    if (!cur || !canManage(req, cur)) throw new HttpError(404, 'No such schedule');
    try {
      return await sched.runSchedule(cur, 'manual');
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, `The report was not sent: ${(e as Error).message}`);
    }
  }

  @Get('/api/report-schedules/:id/runs')
  @Auth('user')
  async runs(@Req() req: Request) {
    const id = Number(req.params.id);
    const cur = await sched.getSchedule(id);
    if (!cur || !canManage(req, cur)) throw new HttpError(404, 'No such schedule');
    return guarded('report runs', async () => ({
      runs: await query('SELECT * FROM report_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 30', [id]),
    }));
  }
}
