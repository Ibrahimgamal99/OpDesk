/**
 * Reports beyond the analytics overview (services/reports): People, one person's page,
 * distribution, service level, callers, trunks, transfers, call quality, activity and queue
 * intervals, each as JSON and as a CSV / Excel file.
 *
 * Every report is read in the caller's analytics scope (core/scope analyticsScope): a
 * supervisor sees their groups' queues and extensions, an agent has no access.
 */
import { Readable } from 'stream';
import { Controller, Req } from '@nestjs/common';
import type { Request } from 'express';
import { getLogger } from '../../core/logger';
import { analyticsScope } from '../../core/scope';
import * as reports from '../../services/reports';
import { buildWorkbook } from '../../services/report-workbook';
import { HttpError } from '../http-error';
import { csvResponse, StreamResponse } from '../respond';
import { Auth, Get, principal } from '../routing';
import { qStr, QueryParams } from '../validation';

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
        const buf = await buildWorkbook([key], p, queues, agents);
        return new StreamResponse(Readable.from([buf]), {
          contentType: XLSX_TYPE, headers: { 'Content-Disposition': `attachment; filename="${base}.xlsx"` },
        });
      }
      const data = await def.build(p, queues, agents);
      const first = def.tables(data)[0]?.rows ?? [[]];
      return csvResponse(`${base}.csv`, first[0] as string[], first.slice(1));
    });
  }
}
