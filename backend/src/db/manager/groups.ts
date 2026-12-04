/**
 * Groups (teams). Who is in a group, which queues it serves and which supervisors run it are
 * dated rows (db/manager/scope-history.ts); this module reads the current ones for the Teams
 * screen and creates / renames groups. A deleted group is archived (scope-history.archiveGroup):
 * hidden here, history kept.
 */

import { getLogger } from '../../core/logger';
import { execute, placeholders, query, queryOne, withConnection } from '../pool';
import type { Executor, Row } from '../pool';

const log = getLogger('db_manager');

export interface GroupQueue {
  extension: string;
  queue_name: string;
}

export interface GroupSupervisor {
  user_id: number;
  can_control: boolean;
}

export interface Group {
  id: number;
  name: string;
  /** Current agent extensions. */
  agent_extensions: string[];
  /** Current queues. */
  queues: GroupQueue[];
  /** Supervisors with a current grant on the group. */
  supervisors: GroupSupervisor[];
  /** Agents of this group who are still in another group too (carried over from before one group per agent). */
  conflicts: string[];
}

/** Current agents, queues and supervisors for a set of group rows (three queries for the whole list). */
async function expandGroups(rows: Row[], conn: Executor): Promise<Group[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id as number);
  const ph = placeholders(ids.length);
  const agents = new Map<number, string[]>(ids.map((i) => [i, []]));
  const queues = new Map<number, GroupQueue[]>(ids.map((i) => [i, []]));
  const sups = new Map<number, GroupSupervisor[]>(ids.map((i) => [i, []]));
  const conflicts = new Map<number, string[]>(ids.map((i) => [i, []]));
  for (const x of await query(
    `SELECT h.group_id, h.agent_ext,
            (SELECT COUNT(*) FROM agent_group_history o WHERE o.agent_ext = h.agent_ext AND o.effective_to IS NULL) AS open_count
       FROM agent_group_history h WHERE h.group_id IN (${ph}) AND h.effective_to IS NULL ORDER BY h.agent_ext`,
    ids,
    conn,
  )) {
    agents.get(x.group_id)?.push(String(x.agent_ext));
    if (Number(x.open_count) > 1) conflicts.get(x.group_id)?.push(String(x.agent_ext));
  }
  for (const x of await query(
    `SELECT h.group_id, h.queue_extension, q.queue_name FROM queue_group_history h LEFT JOIN queues q ON q.extension = h.queue_extension
      WHERE h.group_id IN (${ph}) AND h.effective_to IS NULL ORDER BY h.queue_extension`,
    ids,
    conn,
  )) {
    queues.get(x.group_id)?.push({ extension: String(x.queue_extension), queue_name: String(x.queue_name ?? x.queue_extension) });
  }
  for (const x of await query(
    `SELECT CAST(resource_key AS UNSIGNED) AS group_id, user_id, can_control FROM scope_grants
      WHERE type = 'group' AND user_id IS NOT NULL AND effective_to IS NULL AND resource_key IN (${ph}) ORDER BY user_id`,
    ids.map(String),
    conn,
  )) {
    sups.get(Number(x.group_id))?.push({ user_id: Number(x.user_id), can_control: Boolean(x.can_control) });
  }
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    agent_extensions: agents.get(r.id) ?? [],
    queues: queues.get(r.id) ?? [],
    supervisors: sups.get(r.id) ?? [],
    conflicts: conflicts.get(r.id) ?? [],
  }));
}

/** Every group that is not archived, by name, with its current members. [] on error. */
export async function getGroupsList(): Promise<Group[]> {
  try {
    return await withConnection(async (conn) => {
      const rows = await query('SELECT id, name FROM groups WHERE archived_at IS NULL ORDER BY name', [], conn);
      return expandGroups(rows, conn);
    });
  } catch (e) {
    log.warning('⚠️  Database error get_groups_list: %s', e);
    return [];
  }
}

/** One group (not archived) by id, or null. */
export async function getGroup(groupId: number): Promise<Group | null> {
  try {
    return await withConnection(async (conn) => {
      const row = await queryOne('SELECT id, name FROM groups WHERE id = ? AND archived_at IS NULL', [groupId], conn);
      if (!row) return null;
      return (await expandGroups([row], conn))[0];
    });
  } catch (e) {
    log.warning('⚠️  Database error get_group: %s', e);
    return null;
  }
}

/** True when a group with this name exists (other than `excludeId`): lets a route answer a conflict. */
export async function groupNameExists(name: string, excludeId: number | null = null): Promise<boolean> {
  const n = (name || '').trim();
  if (!n) return false;
  try {
    const row =
      excludeId === null
        ? await queryOne('SELECT id FROM groups WHERE name = ? LIMIT 1', [n])
        : await queryOne('SELECT id FROM groups WHERE name = ? AND id <> ? LIMIT 1', [n, excludeId]);
    return row !== null;
  } catch (e) {
    log.warning('⚠️  Database error group_name_exists: %s', e);
    return false;
  }
}

/** Create a group. Its id, or null for a blank or duplicate name or a DB error. */
export async function createGroup(name: string | null | undefined): Promise<number | null> {
  const n = (name || '').trim();
  if (!n) return null;
  try {
    return (await execute('INSERT INTO groups (name) VALUES (?)', [n])).insertId;
  } catch (e) {
    log.warning('⚠️  Database error create_group: %s', e);
    return null;
  }
}

/** Rename a group (not an archived one). True when a row changed; the same name reads false. */
export async function updateGroup(groupId: number, name: string | null | undefined): Promise<boolean> {
  const n = (name || '').trim();
  if (!n || !groupId) return false;
  try {
    const res = await execute('UPDATE groups SET name = ? WHERE id = ? AND archived_at IS NULL', [n, groupId]);
    return res.affectedRows > 0;
  } catch (e) {
    log.warning('⚠️  Database error update_group: %s', e);
    return false;
  }
}

/** Names of groups by id, archived ones included (history views). */
export async function groupNames(): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  try {
    for (const r of await query('SELECT id, name FROM groups')) out.set(Number(r.id), String(r.name));
  } catch (e) {
    log.warning('⚠️  Database error group_names: %s', e);
  }
  return out;
}
