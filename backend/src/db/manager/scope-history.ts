/**
 * Dated scope: agent group membership, queue <-> group links, user <-> extension ownership and
 * supervisor / API-key grants (schema.sql "Dated scope").
 *
 * One rule for every table: a row covers [effective_from, effective_to); effective_to NULL is
 * the current row. A change never edits the past: it closes the open row at `now` and opens a
 * new one at the same `now`, inside one transaction. Each writer returns true on success and
 * false on a database error (logged), like the other managers.
 */

import { getLogger } from '../../core/logger';
import { sqlTs, type Period } from '../../core/scope';
import { execute, placeholders, query, queryOne, withTransaction } from '../pool';
import type { Executor, Row } from '../pool';

const log = getLogger('db_manager');

export type GrantType = 'group' | 'queue' | 'extension';
export const GRANT_TYPES: GrantType[] = ['group', 'queue', 'extension'];

export interface Grant {
  type: GrantType;
  key: string;
  can_control: boolean;
}

/** Whose grants: a supervisor's (user id) or a limited API key's. */
export type GrantOwner = { userId: number } | { apiKeyId: number };

/** A row's period, with the carried-over start (1970) read as unbounded. */
export function periodOf(row: Row): Period {
  const from = sqlTs(row.effective_from);
  return [from && from > '1970-01-02' ? from : null, sqlTs(row.effective_to)];
}

function ownerCol(owner: GrantOwner): ['user_id' | 'api_key_id', number] {
  return 'userId' in owner ? ['user_id', owner.userId] : ['api_key_id', owner.apiKeyId];
}

function cleanKey(v: unknown): string {
  return String(v ?? '').trim();
}

// ---------------------------------------------------------------------------
// Agent membership
// ---------------------------------------------------------------------------

/** Close every open membership of `ext` and, with a group, open the new one. Inside a transaction. */
async function moveInTx(conn: Executor, ext: string, groupId: number | null, now: Date, actor: number | null): Promise<void> {
  const open = await query('SELECT id, group_id FROM agent_group_history WHERE agent_ext = ? AND effective_to IS NULL FOR UPDATE', [ext], conn);
  if (groupId !== null && open.length === 1 && Number(open[0].group_id) === groupId) return;
  if (open.length) await execute('UPDATE agent_group_history SET effective_to = ? WHERE agent_ext = ? AND effective_to IS NULL', [now, ext], conn);
  if (groupId !== null) {
    await execute('INSERT IGNORE INTO agents (extension, name) VALUES (?, ?)', [ext, ext], conn);
    await execute('INSERT INTO agent_group_history (agent_ext, group_id, effective_from, created_by) VALUES (?, ?, ?, ?)', [ext, groupId, now, actor], conn);
  }
}

/** Move an agent extension to a group (null = no group), effective now. */
export async function moveAgent(ext: string, groupId: number | null, actor: number | null = null): Promise<boolean> {
  const e = cleanKey(ext);
  if (!e) return false;
  try {
    await withTransaction((conn) => moveInTx(conn, e, groupId, new Date(), actor));
    return true;
  } catch (err) {
    log.warning('⚠️  Database error move_agent: %s', err);
    return false;
  }
}

/**
 * Make `exts` the group's current agents: an extension added here leaves its other group; one
 * taken out of the list is left with no group.
 */
export async function setGroupAgents(groupId: number, exts: unknown[], actor: number | null = null): Promise<boolean> {
  const want = new Set(exts.map(cleanKey).filter(Boolean));
  try {
    await withTransaction(async (conn) => {
      const now = new Date();
      const current = await query('SELECT agent_ext FROM agent_group_history WHERE group_id = ? AND effective_to IS NULL', [groupId], conn);
      for (const r of current) if (!want.has(String(r.agent_ext))) await moveInTx(conn, String(r.agent_ext), null, now, actor);
      for (const ext of want) await moveInTx(conn, ext, groupId, now, actor);
    });
    return true;
  } catch (err) {
    log.warning('⚠️  Database error set_group_agents: %s', err);
    return false;
  }
}

/** The current group of each agent extension that has one: ext -> group ids (several = an unresolved legacy conflict). */
export async function currentAgentGroups(): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  for (const r of await query('SELECT agent_ext, group_id FROM agent_group_history WHERE effective_to IS NULL ORDER BY id')) {
    const list = out.get(String(r.agent_ext)) ?? [];
    list.push(Number(r.group_id));
    out.set(String(r.agent_ext), list);
  }
  return out;
}

/** An extension's memberships, newest first (for the admin's history view). */
export async function agentGroupHistory(ext: string): Promise<Row[]> {
  return query(
    'SELECT h.group_id, g.name AS group_name, h.effective_from, h.effective_to, h.created_by FROM agent_group_history h ' +
      'JOIN groups g ON g.id = h.group_id WHERE h.agent_ext = ? ORDER BY h.effective_from DESC, h.id DESC',
    [cleanKey(ext)],
  );
}

// ---------------------------------------------------------------------------
// Queue <-> group links
// ---------------------------------------------------------------------------

/** Make `queues` the group's current queues (by queue extension; 'default' skipped). */
export async function setGroupQueues(groupId: number, queues: unknown[], actor: number | null = null): Promise<boolean> {
  const want = new Set(queues.map(cleanKey).filter((q) => q && q.toLowerCase() !== 'default'));
  try {
    await withTransaction(async (conn) => {
      const now = new Date();
      const current = new Set(
        (await query('SELECT queue_extension FROM queue_group_history WHERE group_id = ? AND effective_to IS NULL FOR UPDATE', [groupId], conn)).map((r) =>
          String(r.queue_extension),
        ),
      );
      for (const q of current) {
        if (!want.has(q)) {
          await execute('UPDATE queue_group_history SET effective_to = ? WHERE group_id = ? AND queue_extension = ? AND effective_to IS NULL', [now, groupId, q], conn);
        }
      }
      for (const q of want) {
        if (current.has(q)) continue;
        await execute('INSERT INTO queues (extension, queue_name) VALUES (?, ?) ON DUPLICATE KEY UPDATE queue_name = queue_name', [q, q], conn);
        await execute('INSERT INTO queue_group_history (queue_extension, group_id, effective_from, created_by) VALUES (?, ?, ?, ?)', [q, groupId, now, actor], conn);
      }
    });
    return true;
  } catch (err) {
    log.warning('⚠️  Database error set_group_queues: %s', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// User <-> extension
// ---------------------------------------------------------------------------

/** Record that `userId` holds `ext` from now (null = none). No-op when it already does. */
export async function setUserExtension(conn: Executor, userId: number, ext: string | null): Promise<void> {
  const e = ext ? cleanKey(ext) : '';
  const open = await query('SELECT extension FROM user_extension_history WHERE user_id = ? AND effective_to IS NULL FOR UPDATE', [userId], conn);
  if (e && open.length === 1 && String(open[0].extension) === e) return;
  const now = new Date();
  if (open.length) await execute('UPDATE user_extension_history SET effective_to = ? WHERE user_id = ? AND effective_to IS NULL', [now, userId], conn);
  if (e) await execute('INSERT INTO user_extension_history (user_id, extension, effective_from) VALUES (?, ?, ?)', [userId, e, now], conn);
}

// ---------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------

/** A grants payload from a request: [{type, key, can_control}] with unknown types and blanks dropped. */
export function parseGrants(raw: unknown): Grant[] {
  const out = new Map<string, Grant>();
  for (const g of Array.isArray(raw) ? raw : []) {
    if (!g || typeof g !== 'object') continue;
    const row = g as Record<string, unknown>;
    const type = String(row.type ?? '') as GrantType;
    const key = cleanKey(row.key);
    if (!GRANT_TYPES.includes(type) || !key) continue;
    out.set(`${type}:${key}`, { type, key, can_control: row.can_control === undefined ? true : Boolean(row.can_control) });
  }
  return [...out.values()];
}

/** The owner's current grants. */
export async function listGrants(owner: GrantOwner): Promise<Grant[]> {
  const [col, id] = ownerCol(owner);
  const rows = await query(`SELECT type, resource_key, can_control FROM scope_grants WHERE ${col} = ? AND effective_to IS NULL ORDER BY type, resource_key`, [id]);
  return rows.map((r) => ({ type: r.type as GrantType, key: String(r.resource_key), can_control: Boolean(r.can_control) }));
}

/** Current grants of many users at once: user id -> grants. */
export async function grantsByUser(userIds: number[]): Promise<Map<number, Grant[]>> {
  const out = new Map<number, Grant[]>(userIds.map((id) => [id, []]));
  if (!userIds.length) return out;
  const rows = await query(
    `SELECT user_id, type, resource_key, can_control FROM scope_grants WHERE user_id IN (${placeholders(userIds.length)}) AND effective_to IS NULL ORDER BY type, resource_key`,
    userIds,
  );
  for (const r of rows) out.get(Number(r.user_id))?.push({ type: r.type, key: String(r.resource_key), can_control: Boolean(r.can_control) });
  return out;
}

/**
 * Make `grants` the owner's current grants: a removed one is closed now, a new one opens now
 * (or at `from`: an API key's limit covers the resources' whole history), and a can_control
 * change is applied in place (it decides control, never history).
 */
export async function setGrants(owner: GrantOwner, grants: Grant[], actor: number | null = null, from: Date | string | null = null): Promise<boolean> {
  const [col, id] = ownerCol(owner);
  const want = new Map(grants.map((g) => [`${g.type}:${g.key}`, g]));
  try {
    await withTransaction(async (conn) => {
      const now = new Date();
      const current = await query(`SELECT id, type, resource_key, can_control FROM scope_grants WHERE ${col} = ? AND effective_to IS NULL FOR UPDATE`, [id], conn);
      const have = new Set<string>();
      for (const r of current) {
        const k = `${r.type}:${r.resource_key}`;
        const g = want.get(k);
        if (!g || have.has(k)) {
          await execute('UPDATE scope_grants SET effective_to = ? WHERE id = ?', [now, r.id], conn);
          continue;
        }
        have.add(k);
        if (Boolean(r.can_control) !== g.can_control) await execute('UPDATE scope_grants SET can_control = ? WHERE id = ?', [g.can_control ? 1 : 0, r.id], conn);
      }
      for (const [k, g] of want) {
        if (have.has(k)) continue;
        await execute(
          `INSERT INTO scope_grants (${col}, type, resource_key, can_control, effective_from, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
          [id, g.type, g.key, g.can_control ? 1 : 0, from ?? now, actor],
          conn,
        );
      }
    });
    return true;
  } catch (err) {
    log.warning('⚠️  Database error set_grants: %s', err);
    return false;
  }
}

/** End every current grant of the owner (role change, deactivation, deletion). */
export async function endAllGrants(owner: GrantOwner, conn?: Executor): Promise<void> {
  const [col, id] = ownerCol(owner);
  await execute(`UPDATE scope_grants SET effective_to = ? WHERE ${col} = ? AND effective_to IS NULL`, [new Date(), id], conn);
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/**
 * Archive a group: hidden from the lists, its queue links and supervisor grants end now, its
 * history stays (reports keep its name). Refused while it still has agents. The name gets an
 * "(archived #id)" suffix so it can be used again.
 */
export async function archiveGroup(groupId: number): Promise<'ok' | 'has_agents' | 'missing' | 'error'> {
  try {
    return await withTransaction(async (conn) => {
      const g = await queryOne('SELECT id, name FROM groups WHERE id = ? AND archived_at IS NULL FOR UPDATE', [groupId], conn);
      if (!g) return 'missing';
      const agents = await queryOne('SELECT COUNT(*) AS n FROM agent_group_history WHERE group_id = ? AND effective_to IS NULL', [groupId], conn);
      if (Number(agents?.n ?? 0) > 0) return 'has_agents';
      const now = new Date();
      await execute('UPDATE queue_group_history SET effective_to = ? WHERE group_id = ? AND effective_to IS NULL', [now, groupId], conn);
      await execute("UPDATE scope_grants SET effective_to = ? WHERE type = 'group' AND resource_key = ? AND effective_to IS NULL", [now, String(groupId)], conn);
      const name = `${String(g.name).slice(0, 70)} (archived #${groupId})`;
      await execute('UPDATE groups SET archived_at = ?, name = ? WHERE id = ?', [now, name, groupId], conn);
      return 'ok';
    });
  } catch (err) {
    log.warning('⚠️  Database error archive_group: %s', err);
    return 'error';
  }
}
