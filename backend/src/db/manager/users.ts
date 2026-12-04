/**
 * OpDesk users (the `users` table of the app database): sign-in lookups, password
 * hashing, admin user management, monitor modes, the WebRTC credential lookup, and the
 * queues an agent logs in to.
 *
 * Accounts sign in by username or extension with a bcrypt password (`$2b$` hashes
 * written by Python's bcrypt verify unchanged under bcryptjs).
 */

import * as bcrypt from 'bcryptjs';
import type { PoolConnection } from 'mysql2/promise';
import { getLogger, pyStr } from '../../core/logger';
import { truthy } from '../../core/py';
import { execute, isDbError, placeholders, query, queryOne, withConnection, withTransaction } from '../pool';
import type { Executor, Row, SqlValue } from '../pool';
import { endAllGrants, setUserExtension } from './scope-history';

const log = getLogger('db_manager');

/** bcrypt.gensalt() default work factor. */
export const BCRYPT_ROUNDS = 12;

export const VALID_ROLES = ['admin', 'supervisor', 'agent'] as const;
export type UserRole = (typeof VALID_ROLES)[number];

export const VALID_MONITOR_MODES = ['listen', 'whisper', 'barge'] as const;

function isValidMonitorMode(m: unknown): m is string {
  return (VALID_MONITOR_MODES as readonly unknown[]).includes(m);
}

/** A users row as the auth lookups return it (password_hash included). */
export interface AuthUserRow extends Row {
  id: number;
  username: string;
  extension: string | null;
  name: string | null;
  role: UserRole;
  password_hash: string | null;
  is_active: number;
}

/** A users row without the hash, plus the monitor modes. */
export interface UserWithModes extends Row {
  id: number;
  username: string;
  extension: string | null;
  name: string | null;
  role: UserRole;
  is_active: number;
  monitor_modes: string[];
}

const AUTH_COLS = 'id, username, extension, name, role, password_hash, is_active';
const PUBLIC_COLS = 'id, username, extension, name, role, is_active';

/** `(s or '').strip() or None` */
function strippedOrNull(v: unknown): string | null {
  const s = truthy(v) ? pyStr(v).trim() : '';
  return s || null;
}

/** bcrypt hash of a password, as Python's bcrypt.hashpw(pw, gensalt()). */
export async function hashUserPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

/** User by username, with password_hash and name. null when absent or on error. */
export async function getUserByUsername(username: string): Promise<AuthUserRow | null> {
  try {
    return await queryOne<AuthUserRow>(`SELECT ${AUTH_COLS} FROM users WHERE username = ?`, [username]);
  } catch (e) {
    log.warning('⚠️  Database error get_user_by_username: %s', e);
    return null;
  }
}

/** User by extension, with password_hash and name. null for a blank extension, absent row or error. */
export async function getUserByExtension(extension: string | null | undefined): Promise<AuthUserRow | null> {
  if (!extension || !String(extension).trim()) return null;
  try {
    return await queryOne<AuthUserRow>(`SELECT ${AUTH_COLS} FROM users WHERE extension = ?`, [String(extension).trim()]);
  } catch (e) {
    log.warning('⚠️  Database error get_user_by_extension: %s', e);
    return null;
  }
}

/** Plain password against a bcrypt hash. False for empty input or a malformed hash. */
export async function verifyUserPassword(passwordHash: string | null | undefined, password: string | null | undefined): Promise<boolean> {
  if (!passwordHash || !password) return false;
  try {
    return await bcrypt.compare(password, passwordHash);
  } catch (e) {
    log.debug('Password verify failed: %s', e);
    return false;
  }
}

/** Stamp last_login_at. Never raises. */
export async function updateLastLogin(userId: number): Promise<void> {
  try {
    await execute('UPDATE users SET last_login_at = NOW() WHERE id = ?', [userId]);
  } catch (e) {
    log.warning('⚠️  Database error update_last_login: %s', e);
  }
}

export interface AuthenticatedUser {
  id: number;
  username: string;
  extension: string | null;
  name: string | null;
  role: UserRole;
}

/**
 * Authenticate by username or extension and password. Returns
 * {id, username, extension, name, role} (never the hash) or null. Inactive accounts
 * fail. Stamps last_login_at on success.
 */
export async function authenticateUser(login: string | null | undefined, password: string | null | undefined): Promise<AuthenticatedUser | null> {
  if (!login || !password) return null;
  const who = String(login).trim();
  let user = await getUserByUsername(who);
  if (!user) user = await getUserByExtension(who);
  if (!user) return null;
  // user.get('is_active', 1): a NULL column reads as inactive, like Python's falsy None.
  if (!truthy(user.is_active)) return null;
  if (!(await verifyUserPassword(user.password_hash || '', password))) return null;
  await updateLastLogin(user.id);
  return {
    id: user.id,
    username: user.username,
    extension: user.extension ?? null,
    name: user.name ?? null,
    role: user.role,
  };
}

// ---------------------------------------------------------------------------
// User management (admin)
// ---------------------------------------------------------------------------

/** Monitor modes of many users in one query: user_id -> valid modes (default ['listen']). */
async function monitorModesFor(userIds: number[], target: Executor = 'app'): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>(userIds.map((id) => [id, []]));
  if (userIds.length) {
    try {
      const rows = await query(
        `SELECT user_id, mode FROM user_monitor_modes WHERE user_id IN (${placeholders(userIds.length)}) ORDER BY user_id, mode`,
        userIds,
        target,
      );
      for (const r of rows) {
        if (isValidMonitorMode(r.mode)) out.get(r.user_id)?.push(r.mode);
      }
    } catch (e) {
      log.warning('⚠️  Database error get_user_monitor_modes: %s', e);
    }
  }
  for (const [id, modes] of out) if (!modes.length) out.set(id, ['listen']);
  return out;
}

/** All users (no hash) ordered by username, each with monitor_modes. [] on error. */
export async function getAllUsers(): Promise<UserWithModes[]> {
  try {
    const rows = await query(`SELECT ${PUBLIC_COLS} FROM users ORDER BY username`);
    const modes = await monitorModesFor(rows.map((r) => r.id as number));
    return rows.map((r) => ({ ...r, monitor_modes: modes.get(r.id) ?? ['listen'] }) as UserWithModes);
  } catch (e) {
    log.warning('⚠️  Database error get_all_users: %s', e);
    return [];
  }
}

export interface CreateUserOptions {
  name?: string | null;
  extension?: string | null;
  role?: string | null;
  monitorMode?: string | null;
  monitorModes?: string[] | null;
}

/**
 * Create a user. Returns the new id, or null for a blank/duplicate username, a
 * duplicate extension, or a DB error. An unknown role becomes 'supervisor'. Monitor
 * modes: `monitorModes` when given, else [monitorMode || 'listen'].
 */
export async function createUser(username: string, password: string | null | undefined, opts: CreateUserOptions = {}): Promise<number | null> {
  if (!username || !username.trim()) return null;
  const uname = username.trim();
  if (await getUserByUsername(uname)) return null;
  const extension = opts.extension ?? null;
  if (extension !== null && String(extension).trim()) {
    if (await getUserByExtension(String(extension).trim())) return null;
  }
  let passwordHash: string;
  try {
    passwordHash = await hashUserPassword(password || '');
  } catch (e) {
    log.warning('Password hash failed: %s', e);
    return null;
  }
  const role = opts.role && (VALID_ROLES as readonly string[]).includes(opts.role) ? opts.role : 'supervisor';
  let userId: number;
  try {
    const res = await execute('INSERT INTO users (username, extension, password_hash, name, role) VALUES (?, ?, ?, ?, ?)', [
      uname,
      strippedOrNull(extension),
      passwordHash,
      strippedOrNull(opts.name),
      role,
    ]);
    userId = res.insertId;
    if (strippedOrNull(extension)) await setUserExtension('app', userId, strippedOrNull(extension));
  } catch (e) {
    log.warning('⚠️  Database error create_user: %s', e);
    return null;
  }
  if (opts.monitorModes !== null && opts.monitorModes !== undefined) await setUserMonitorModes(userId, opts.monitorModes);
  else await setUserMonitorModes(userId, [opts.monitorMode || 'listen']);
  return userId;
}

export interface UpdateUserOptions {
  username?: string | null;
  name?: string | null;
  extension?: string | null;
  role?: string | null;
  isActive?: boolean | null;
  monitorMode?: string | null;
  monitorModes?: string[] | null;
  password?: string | null;
}

/**
 * Update a user; only the given fields change. The row is chosen by `userId`, or by
 * `extension` when userId is null (Python's fallback). An unknown role is ignored, an
 * empty password leaves the hash alone. True on success (including "nothing to change").
 * Duplicate username/extension raise an integrity error inside, so this returns false.
 */
export async function updateUser(userId: number | null, opts: UpdateUserOptions = {}): Promise<boolean> {
  const updates: string[] = [];
  const params: SqlValue[] = [];
  if (opts.username !== null && opts.username !== undefined) {
    updates.push('username = ?');
    params.push(opts.username.trim());
  }
  if (opts.name !== null && opts.name !== undefined) {
    updates.push('name = ?');
    params.push(strippedOrNull(opts.name));
  }
  if (opts.extension !== null && opts.extension !== undefined) {
    updates.push('extension = ?');
    params.push(pyStr(opts.extension).trim() || null);
  }
  if (opts.role && (VALID_ROLES as readonly string[]).includes(opts.role)) {
    updates.push('role = ?');
    params.push(opts.role);
  }
  if (opts.isActive !== null && opts.isActive !== undefined) {
    updates.push('is_active = ?');
    params.push(opts.isActive ? 1 : 0);
  }
  if (opts.password) {
    try {
      const hash = await hashUserPassword(opts.password);
      updates.push('password_hash = ?');
      params.push(hash);
    } catch {
      /* Python: pass */
    }
  }
  try {
    if (updates.length) {
      let where: string | null = null;
      if (userId !== null && userId !== undefined) {
        where = 'id = ?';
        params.push(userId);
      } else if (opts.extension !== null && opts.extension !== undefined) {
        where = 'extension = ?';
        params.push(pyStr(opts.extension).trim() || null);
      }
      if (where) await execute(`UPDATE users SET ${updates.join(', ')} WHERE ${where}`, params);
    }
    if (userId !== null && userId !== undefined) {
      // Dated scope: who held the extension from when, and a supervisor who stops being one
      // (another role, or switched off) loses every assignment now.
      if (opts.extension !== null && opts.extension !== undefined) await setUserExtension('app', userId, pyStr(opts.extension).trim() || null);
      const leftSupervisor = Boolean(opts.role && (VALID_ROLES as readonly string[]).includes(opts.role) && opts.role !== 'supervisor');
      if (leftSupervisor || opts.isActive === false) await endAllGrants({ userId });
    }
    if (opts.monitorModes !== null && opts.monitorModes !== undefined) {
      await setUserMonitorModes(userId, opts.monitorModes);
    }
    return true;
  } catch (e) {
    log.warning('⚠️  Database error update_user: %s', e);
    return false;
  }
}

/** Delete a user and their monitor modes, ending their assignments and extension, in one transaction. */
export async function deleteUser(userId: number): Promise<boolean> {
  try {
    await withTransaction(async (conn) => {
      await endAllGrants({ userId }, conn);
      await setUserExtension(conn, userId, null);
      try {
        await execute('DELETE FROM user_monitor_modes WHERE user_id = ?', [userId], conn);
      } catch {
        /* table may be missing on an old install */
      }
      await execute('DELETE FROM users WHERE id = ?', [userId], conn);
    });
    return true;
  } catch (e) {
    log.warning('⚠️  Database error delete_user: %s', e);
    return false;
  }
}

/** Monitor modes of one user. ['listen'] when none are set or on error. */
export async function getUserMonitorModes(userId: number): Promise<string[]> {
  return (await monitorModesFor([userId])).get(userId) ?? ['listen'];
}

/** Replace a user's monitor modes (invalid ones dropped; none valid -> ['listen']). */
export async function setUserMonitorModes(userId: number | null | undefined, modes: readonly unknown[] | null | undefined): Promise<boolean> {
  if (!truthy(userId)) return false;
  let valid = (modes || []).filter(isValidMonitorMode);
  if (!valid.length) valid = ['listen'];
  try {
    await withTransaction(async (conn) => {
      await execute('DELETE FROM user_monitor_modes WHERE user_id = ?', [userId as number], conn);
      for (const m of valid) {
        await execute('INSERT INTO user_monitor_modes (user_id, mode) VALUES (?, ?)', [userId as number, m], conn);
      }
    });
    return true;
  } catch (e) {
    log.warning('⚠️  Database error set_user_monitor_modes: %s', e);
    return false;
  }
}

/**
 * {extension, webrtc} of a user (WebRTC softphone), or null when the user does not exist.
 * `webrtc` is users.webrtc = 'yes': whether the browser softphone may register at all.
 */
export async function getUserWebrtcCredentials(userId: number): Promise<{ extension: string | null; webrtc: boolean } | null> {
  try {
    const row = await queryOne('SELECT extension, webrtc FROM users WHERE id = ?', [userId]);
    if (!row) return null;
    return { extension: row.extension ?? null, webrtc: pyStr(row.webrtc ?? '').trim().toLowerCase() === 'yes' };
  } catch (e) {
    log.warning('⚠️  Database error get_user_webrtc_credentials: %s', e);
    return null;
  }
}

/** User by id (no hash; includes name and monitor_modes), or null. */
export async function getUserById(userId: number): Promise<UserWithModes | null> {
  try {
    const row = await queryOne(`SELECT ${PUBLIC_COLS} FROM users WHERE id = ?`, [userId]);
    if (!row) return null;
    return { ...row, monitor_modes: await getUserMonitorModes(userId) } as UserWithModes;
  } catch (e) {
    log.warning('⚠️  Database error get_user_by_id: %s', e);
    return null;
  }
}

/**
 * Display name for an extension from the OpDesk users table, or null. Feeds the CRM
 * payload's agent_name and the CDR identity overlay.
 */
export async function getAgentNameByExtension(extension: string | null | undefined): Promise<string | null> {
  if (!extension) return null;
  try {
    const row = await queryOne("SELECT name FROM users WHERE extension = ? AND name IS NOT NULL AND name != '' LIMIT 1", [
      String(extension),
    ]);
    return row ? row.name || null : null;
  } catch (e) {
    log.warning('get_agent_name_by_extension(%s): %s', extension, e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Queue login: the queues an agent extension serves through its current group
// ---------------------------------------------------------------------------

async function currentGroupQueues(ext: string): Promise<string[]> {
  const rows = await query(
    `SELECT DISTINCT q.queue_extension FROM agent_group_history a
       JOIN queue_group_history q ON q.group_id = a.group_id AND q.effective_to IS NULL
      WHERE a.agent_ext = ? AND a.effective_to IS NULL ORDER BY q.queue_extension`,
    [ext],
  );
  return rows.filter((r) => truthy(r.queue_extension)).map((r) => pyStr(r.queue_extension));
}

/**
 * Queue extensions an agent may log in to / out of: the current queues of the agent
 * extension's current group. [] when in no group or on error.
 */
export async function getAgentLoginQueues(agentExt: unknown): Promise<string[]> {
  const ext = truthy(agentExt) ? pyStr(agentExt).trim() : '';
  if (!ext) return [];
  try {
    return await currentGroupQueues(ext);
  } catch (e) {
    log.warning('⚠️  Database error get_agent_login_queues: %s', e);
    return [];
  }
}

/**
 * The agent's group queues, or null when the read failed. For callers that act on the answer
 * (a group change moving a logged-in agent): [] must mean "no queues", never "the database
 * did not answer".
 */
export async function getAgentLoginQueuesOrNull(agentExt: unknown): Promise<string[] | null> {
  const ext = truthy(agentExt) ? pyStr(agentExt).trim() : '';
  if (!ext) return [];
  try {
    return await currentGroupQueues(ext);
  } catch (e) {
    log.warning('⚠️  Database error get_agent_login_queues: %s', e);
    return null;
  }
}
