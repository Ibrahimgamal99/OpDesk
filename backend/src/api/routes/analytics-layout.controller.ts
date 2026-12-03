/**
 * Analytics page layouts (services/analytics-layout.ts): what a page shows, and in what order.
 *
 *   GET    /api/analytics/layout?page=                     what the caller sees on a page
 *   GET    /api/analytics/layouts/scopes                   where the caller may save one
 *   GET    /api/analytics/layouts/:scope/:scope_id/:page    one saved layout (null when none)
 *   PUT    /api/analytics/layouts/:scope/:scope_id/:page    save it ({items: [{id, shown}]})
 *   DELETE /api/analytics/layouts/:scope/:scope_id/:page    remove it (back to the next level)
 */
import { Controller, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  assertMayEdit, deleteLayout, editableScopes, isLayoutPage, LayoutError, normalizeItems, readLayout, resolveLayout,
  saveLayout, type LayoutActor, type LayoutPage, type LayoutScope,
} from '../../services/analytics-layout';
import { HttpError } from '../http-error';
import { Auth, Delete, Get, Put, principal } from '../routing';
import { parseBody, qStr, type QueryParams, v } from '../validation';

const SCOPES: readonly LayoutScope[] = ['default', 'group', 'user'];

function actorOf(req: Request): LayoutActor {
  const p = principal(req);
  return { id: typeof p.id === 'number' ? p.id : null, role: String(p.role), api_key: !!p.api_key };
}

function pageOf(raw: unknown): LayoutPage {
  if (!isLayoutPage(raw)) throw new HttpError(404, 'Unknown analytics page');
  return raw;
}

function target(req: Request): { scope: LayoutScope; scopeId: number; page: LayoutPage } {
  const scope = String(req.params.scope) as LayoutScope;
  if (!SCOPES.includes(scope)) throw new HttpError(404, 'Unknown layout scope');
  const scopeId = Number(req.params.scope_id);
  if (!Number.isInteger(scopeId) || scopeId < 0) throw new HttpError(404, 'Unknown layout scope id');
  return { scope, scopeId, page: pageOf(req.params.page) };
}

/** A LayoutError as the HTTP error it names. */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof LayoutError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

export const LayoutBody = v.model({ items: v.list() });

@Controller()
export class AnalyticsLayoutController {
  @Get('/api/analytics/layout')
  @Auth('user')
  async getLayout(@Req() req: Request) {
    const page = pageOf(qStr(req.query as QueryParams, 'page', null));
    const actor = actorOf(req);
    return resolveLayout(actor.api_key ? null : actor.id, page);
  }

  @Get('/api/analytics/layouts/scopes')
  @Auth('user')
  async getScopes(@Req() req: Request) {
    return { scopes: await editableScopes(actorOf(req)) };
  }

  @Get('/api/analytics/layouts/:scope/:scope_id/:page')
  @Auth('user')
  async getSaved(@Req() req: Request) {
    const { scope, scopeId, page } = target(req);
    return run(async () => {
      await assertMayEdit(actorOf(req), scope, scopeId);
      return { items: await readLayout(scope, scopeId, page) };
    });
  }

  @Put('/api/analytics/layouts/:scope/:scope_id/:page')
  @Auth('user')
  async putLayout(@Req() req: Request) {
    const { scope, scopeId, page } = target(req);
    const body = parseBody(LayoutBody, req.body);
    return run(async () => {
      const actor = actorOf(req);
      await assertMayEdit(actor, scope, scopeId);
      const items = normalizeItems(page, body.items);
      await saveLayout(scope, scopeId, page, items, actor.id);
      return { items };
    });
  }

  @Delete('/api/analytics/layouts/:scope/:scope_id/:page')
  @Auth('user')
  async deleteLayout(@Req() req: Request) {
    const { scope, scopeId, page } = target(req);
    return run(async () => {
      await assertMayEdit(actorOf(req), scope, scopeId);
      return { removed: await deleteLayout(scope, scopeId, page) };
    });
  }
}
