/**
 * Analytics page layouts: which KPI cards, charts and table columns a page shows, and in what
 * order, per person. Only what is shown changes: every figure keeps its formula and scope.
 *
 * Who sets what:
 *   * everyone (agents too): their own layout (scope user);
 *   * a supervisor: the default of the groups they run (scope group, their user_groups);
 *   * an admin: the default for everyone (scope default) and any group's default.
 * A person sees: their own layout > their groups' defaults together (an item shows when any
 * of those groups shows it; the order is the first group's) > the default for everyone >
 * the built-in page. Nobody edits another person's layout, admins included.
 */
import { getLogger } from '../core/logger';
import * as dbm from '../db/db-manager';
import { execute, query, queryOne } from '../db/pool';

const log = getLogger('services.analytics_layout');

/** Every page's items, in built-in order. The frontend has the labels for the same ids. */
export const LAYOUT_CATALOG = {
  overview: ['summary', 'directions', 'queueService', 'traffic', 'statusMix', 'whoEnded'],
  queues: ['queueCards', 'compare', 'detail'],
  agents: [
    'total_calls', 'answered_calls', 'inbound_calls', 'outbound_calls', 'internal_calls',
    'missed_calls', 'aht_secs', 'sla_contribution_pct', 'trend',
  ],
} as const;

export type LayoutPage = keyof typeof LAYOUT_CATALOG;
export type LayoutScope = 'default' | 'group' | 'user';
export interface LayoutItem { id: string; shown: boolean }

export class LayoutError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function isLayoutPage(p: unknown): p is LayoutPage {
  return typeof p === 'string' && Object.prototype.hasOwnProperty.call(LAYOUT_CATALOG, p);
}

/** The built-in layout: every item, shown, in catalog order. */
export function builtinLayout(page: LayoutPage): LayoutItem[] {
  return LAYOUT_CATALOG[page].map((id) => ({ id, shown: true }));
}

/**
 * A layout as sent or stored, made complete: known ids only, each once, in the order given,
 * then any catalog item it lacks (one added to the page later) appended, shown. Throws 422
 * on an unknown id or a malformed entry.
 */
export function normalizeItems(page: LayoutPage, raw: unknown, strict = true): LayoutItem[] {
  if (!Array.isArray(raw)) {
    if (strict) throw new LayoutError(422, 'items must be a list of {id, shown}');
    return builtinLayout(page);
  }
  const known = new Set<string>(LAYOUT_CATALOG[page]);
  const out: LayoutItem[] = [];
  const seen = new Set<string>();
  for (const it of raw) {
    const id = it && typeof it === 'object' ? (it as { id?: unknown }).id : undefined;
    const shown = it && typeof it === 'object' ? (it as { shown?: unknown }).shown : undefined;
    if (typeof id !== 'string' || typeof shown !== 'boolean') {
      if (strict) throw new LayoutError(422, 'each item needs an id (text) and shown (true or false)');
      continue;
    }
    if (!known.has(id)) {
      if (strict) throw new LayoutError(422, `unknown item '${id}' for page '${page}'`);
      continue; // an item the page no longer has: dropped on read
    }
    if (seen.has(id)) {
      if (strict) throw new LayoutError(422, `item '${id}' appears twice`);
      continue;
    }
    seen.add(id);
    out.push({ id, shown });
  }
  for (const id of LAYOUT_CATALOG[page]) if (!seen.has(id)) out.push({ id, shown: true });
  return out;
}

async function readRow(scope: LayoutScope, scopeId: number, page: LayoutPage): Promise<LayoutItem[] | null> {
  const row = await queryOne('SELECT items FROM analytics_layouts WHERE scope = ? AND scope_id = ? AND page = ?', [scope, scopeId, page]);
  if (!row) return null;
  try {
    return normalizeItems(page, JSON.parse(String(row.items)), false);
  } catch {
    log.warning('analytics layout %s/%s/%s is not valid JSON; ignored', scope, scopeId, page);
    return null;
  }
}

/** Groups' defaults together: an item shows when any group shows it; the first group's order. */
export function mergeGroupLayouts(page: LayoutPage, layouts: LayoutItem[][]): LayoutItem[] | null {
  if (!layouts.length) return null;
  const shown = new Set(layouts.flatMap((l) => l.filter((i) => i.shown).map((i) => i.id)));
  return layouts[0].map((i) => ({ id: i.id, shown: shown.has(i.id) }));
}

export interface ResolvedLayout {
  items: LayoutItem[];
  source: 'user' | 'group' | 'default' | 'builtin';
}

/** What `userId` sees on `page`. */
export async function resolveLayout(userId: number | null, page: LayoutPage): Promise<ResolvedLayout> {
  if (userId !== null) {
    const own = await readRow('user', userId, page);
    if (own) return { items: own, source: 'user' };
    const groupIds = await dbm.getUserGroupIds(userId);
    const groups: LayoutItem[][] = [];
    for (const g of groupIds) {
      const l = await readRow('group', Number(g), page);
      if (l) groups.push(l);
    }
    const merged = mergeGroupLayouts(page, groups);
    if (merged) return { items: merged, source: 'group' };
  }
  const def = await readRow('default', 0, page);
  if (def) return { items: def, source: 'default' };
  return { items: builtinLayout(page), source: 'builtin' };
}

export interface LayoutActor { id: number | null; role: string; api_key?: boolean }

/** Throws 403 / 404 unless `actor` may write the layout of (scope, scopeId). */
export async function assertMayEdit(actor: LayoutActor, scope: LayoutScope, scopeId: number): Promise<void> {
  if (actor.api_key || actor.id === null) throw new LayoutError(403, 'An API key cannot change layouts');
  if (scope === 'user') {
    if (scopeId !== actor.id) throw new LayoutError(403, "Only you can change your own layout");
    return;
  }
  if (scope === 'default') {
    if (actor.role !== 'admin') throw new LayoutError(403, 'Only an admin sets the default for everyone');
    if (scopeId !== 0) throw new LayoutError(404, 'The default layout has scope id 0');
    return;
  }
  if (actor.role === 'admin') {
    if (!(await dbm.getGroup(scopeId))) throw new LayoutError(404, 'Group not found');
    return;
  }
  if (actor.role === 'supervisor' && (await dbm.getUserGroupIds(actor.id)).map(Number).includes(scopeId)) return;
  throw new LayoutError(403, 'You can set the default only for the groups you run');
}

/** The scopes `actor` may save a layout for: own, then groups, then everyone. */
export async function editableScopes(actor: LayoutActor): Promise<Array<{ scope: LayoutScope; scope_id: number; name: string | null }>> {
  if (actor.api_key || actor.id === null) return [];
  const out: Array<{ scope: LayoutScope; scope_id: number; name: string | null }> = [{ scope: 'user', scope_id: actor.id, name: null }];
  if (actor.role === 'admin' || actor.role === 'supervisor') {
    const all = await dbm.getGroupsList();
    const mine = actor.role === 'admin' ? null : new Set((await dbm.getUserGroupIds(actor.id)).map(Number));
    for (const g of all) if (!mine || mine.has(Number(g.id))) out.push({ scope: 'group', scope_id: Number(g.id), name: g.name });
  }
  if (actor.role === 'admin') out.push({ scope: 'default', scope_id: 0, name: null });
  return out;
}

export async function readLayout(scope: LayoutScope, scopeId: number, page: LayoutPage): Promise<LayoutItem[] | null> {
  return readRow(scope, scopeId, page);
}

export async function saveLayout(scope: LayoutScope, scopeId: number, page: LayoutPage, items: LayoutItem[], by: number | null): Promise<void> {
  await execute(
    `INSERT INTO analytics_layouts (scope, scope_id, page, items, updated_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE items = VALUES(items), updated_by = VALUES(updated_by)`,
    [scope, scopeId, page, JSON.stringify(items), by],
  );
}

export async function deleteLayout(scope: LayoutScope, scopeId: number, page: LayoutPage): Promise<boolean> {
  const r = await execute('DELETE FROM analytics_layouts WHERE scope = ? AND scope_id = ? AND page = ?', [scope, scopeId, page]);
  return r.affectedRows > 0;
}
