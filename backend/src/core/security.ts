/**
 * Authentication and authorization.
 *
 * OpDesk owns its sessions: `POST /api/auth/login` checks a bcrypt password and signs an
 * HS256 JWT (`sub` = user id, `username`, `role`, 24 h). Every request carries it as
 * `Authorization: Bearer <jwt>`; this module verifies it, reloads the user's role and scope
 * from the DB (so a role or group change applies on the next request), and turns that into
 * the request principal. Also here: machine API keys (`opd_...`), the login brute-force
 * limiter, and the guards routes use to require a login, a role or an API-key scope (wired
 * to routes by @Auth in api/routing.ts).
 *
 * Visibility rules (what a principal may SEE) live in core/scope.ts; this module only loads
 * the lists those rules read.
 */

import * as crypto from 'crypto';
import bcrypt from 'bcryptjs';
import type { Request } from 'express';
import { clientHost } from '../api/client-host';
import { HttpError } from '../api/http-error';
import { placeholders, query, queryOne, execute } from '../db/pool';
import { periodOf } from '../db/manager/scope-history';
import type { Row } from '../db/pool';
import { env } from './config';
import { getLogger } from './logger';
import { logAuthFailure } from './security-log';
import { nowIso } from './py';
import { runtime } from './runtime';
import { filterLiveState, liveExtensions, liveQueues, type HistoryWindows, type Period } from './scope';
import { scopeFromPrincipal } from './ws-manager';

const log = getLogger('core.security');

// ---------------------------------------------------------------------------
// Principal and scope
// ---------------------------------------------------------------------------

export type Role = 'admin' | 'supervisor' | 'agent';

/** The request principal every route receives (keys as the Python dict had them). */
export interface Principal {
  id: number | null;
  username: string;
  name: string | null;
  role: Role;
  extension: string | null;
  monitor_modes: string[];
  // HISTORY scope (call log, recordings, journey, VAD, analytics, notifications). null = unrestricted.
  allowed_agent_extensions: string[] | null;
  allowed_queue_names: string[] | null;
  // LIVE scope (extensions/queues/active-calls panels and WS frames). null = unrestricted.
  live_agent_extensions: string[] | null;
  live_queue_names: string[] | null;
  // The periods behind the history lists (null = unrestricted), what they may control
  // (state changes, hangup, transfer...; null = anything), and whether colleagues are shown
  // as presence only (agents).
  history_windows: HistoryWindows | null;
  control_agent_extensions: string[] | null;
  presence_only: boolean;
  api_key?: boolean;
  api_key_id?: number | null;
  scopes?: string[];
}

/** _get_user_scope's result, plus the live lists and the account fields the principal needs. */
export interface UserScope {
  user_id: number;
  /** false when the user row is gone or deactivated (the token no longer authenticates). */
  exists: boolean;
  is_active: boolean;
  username: string | null;
  name: string | null;
  role: Role;
  extension: string | null;
  monitor_modes: string[];
  allowed_agent_extensions: string[] | null;
  allowed_queue_names: string[] | null;
  live_agent_extensions: string[] | null;
  live_queue_names: string[] | null;
  history_windows: HistoryWindows | null;
  control_agent_extensions: string[] | null;
  presence_only: boolean;
}

const VALID_MONITOR_MODES = new Set(['listen', 'whisper', 'barge']);

function strList(rows: Row[], key: string): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const v = r[key];
    if (v !== null && v !== undefined && String(v) !== '' && !out.includes(String(v))) out.push(String(v));
  }
  return out;
}

/** get_user_monitor_modes: modes from user_monitor_modes, default ['listen'] when none. */
async function userMonitorModes(userId: number): Promise<string[]> {
  try {
    const rows = await query('SELECT mode FROM user_monitor_modes WHERE user_id = ? ORDER BY mode', [userId]);
    const modes = rows.map((r) => String(r.mode)).filter((m) => VALID_MONITOR_MODES.has(m));
    return modes.length ? modes : ['listen'];
  } catch (e) {
    log.warning('Database error get_user_monitor_modes: %s', e);
    return ['listen'];
  }
}

// ---------------------------------------------------------------------------
// Dated scope (schema.sql "Dated scope"; writers in db/manager/scope-history.ts)
// ---------------------------------------------------------------------------

/** Everything the dated scope gives one principal. */
interface LoadedScope {
  history: HistoryWindows;
  liveExts: string[];
  liveQueues: string[];
  controlExts: string[];
}

function addPeriod(map: Record<string, Period[]>, key: unknown, p: Period): void {
  const k = String(key ?? '').trim();
  if (!k) return;
  (map[k] ??= []).push(p);
}

function pushUnique(list: string[], v: unknown): void {
  const s = String(v ?? '').trim();
  if (s && !list.includes(s)) list.push(s);
}

/** The periods a user held their extension; unbounded when no history row exists (never set through OpDesk). */
async function ownExtensionPeriods(userId: number, extension: string | null): Promise<Record<string, Period[]>> {
  const out: Record<string, Period[]> = {};
  const rows = await query('SELECT extension, effective_from, effective_to FROM user_extension_history WHERE user_id = ?', [userId]);
  for (const r of rows) addPeriod(out, r.extension, periodOf(r));
  if (extension && !out[extension] && !rows.length) out[extension] = [[null, null]];
  return out;
}

/**
 * The scope of a set of current grants (a supervisor's or a limited API key's), plus any
 * extension periods the caller already owns (a supervisor's own extension).
 *
 *   group grant      the agents' calls while they were in the group, the group's queues
 *                    while they were linked; live = current members and queues
 *   queue grant      the whole queue from the grant's start
 *   extension grant  that extension from the grant's start
 */
async function grantScope(grants: Row[], own: Record<string, Period[]>): Promise<LoadedScope> {
  const history: HistoryWindows = { ext: { ...own }, queue: {}, queue_full: [] };
  const liveExts: string[] = Object.keys(own);
  const liveQueues: string[] = [];
  const controlExts: string[] = Object.keys(own);
  const groupIds: number[] = [];
  const controlGroups = new Set<number>();
  for (const g of grants) {
    const key = String(g.resource_key);
    const from = periodOf(g)[0];
    if (g.type === 'group') {
      groupIds.push(Number(key));
      if (g.can_control) controlGroups.add(Number(key));
    } else if (g.type === 'queue') {
      addPeriod(history.queue, key, [from, null]);
      pushUnique(history.queue_full, key);
      pushUnique(liveQueues, key);
    } else {
      addPeriod(history.ext, key, [from, null]);
      pushUnique(liveExts, key);
      if (g.can_control) pushUnique(controlExts, key);
    }
  }
  if (groupIds.length) {
    const ph = placeholders(groupIds.length);
    for (const m of await query(`SELECT agent_ext, group_id, effective_from, effective_to FROM agent_group_history WHERE group_id IN (${ph})`, groupIds)) {
      addPeriod(history.ext, m.agent_ext, periodOf(m));
      if (m.effective_to === null) {
        pushUnique(liveExts, m.agent_ext);
        if (controlGroups.has(Number(m.group_id))) pushUnique(controlExts, m.agent_ext);
      }
    }
    for (const q of await query(`SELECT queue_extension, effective_from, effective_to FROM queue_group_history WHERE group_id IN (${ph})`, groupIds)) {
      addPeriod(history.queue, q.queue_extension, periodOf(q));
      if (q.effective_to === null) pushUnique(liveQueues, q.queue_extension);
    }
  }
  return { history, liveExts, liveQueues, controlExts };
}

/** A supervisor's current grants. */
async function userGrantRows(userId: number): Promise<Row[]> {
  return query('SELECT type, resource_key, can_control, effective_from FROM scope_grants WHERE user_id = ? AND effective_to IS NULL', [userId]);
}

/** The agent extension's current group(s): [current members, current queues]. */
async function agentTeam(extension: string | null): Promise<[string[], string[]]> {
  if (!extension) return [[], []];
  const groups = (await query('SELECT group_id FROM agent_group_history WHERE agent_ext = ? AND effective_to IS NULL', [extension])).map((r) => Number(r.group_id));
  if (!groups.length) return [[], []];
  const ph = placeholders(groups.length);
  const members = await query(`SELECT DISTINCT agent_ext FROM agent_group_history WHERE group_id IN (${ph}) AND effective_to IS NULL`, groups);
  const queues = await query(`SELECT DISTINCT queue_extension FROM queue_group_history WHERE group_id IN (${ph}) AND effective_to IS NULL`, groups);
  return [strList(members, 'agent_ext'), strList(queues, 'queue_extension')];
}

/** Queues an agent logs into: the current queues of their extension's current group. */
export async function agentLoginQueues(user: { id: number | null; extension?: string | null }): Promise<string[]> {
  const ext = String(user.extension ?? '').trim();
  if (!ext) return [];
  try {
    return (await agentTeam(ext))[1].filter(Boolean);
  } catch (e) {
    log.warning('Database error get_agent_login_queues: %s', e);
    return [];
  }
}

/**
 * _user_is_agent: the user's extension has queues to log in to, so the softphone header shows
 * the queue headset toggle; otherwise it is a plain extension with only Idle <-> DND.
 */
export async function isAgentUser(user: { id: number | null; extension?: string | null }): Promise<boolean> {
  try {
    return Boolean(user.extension) && (await agentLoginQueues(user)).length > 0;
  } catch (e) {
    log.warning('is_agent lookup failed for user %s: %s', user.id, e);
    return false;
  }
}

/**
 * Load a user's role, extension, monitor modes and both scopes (_get_user_scope).
 *
 *   admin       every list null (unrestricted).
 *   supervisor  their current grants (scope_grants): history = the periods those grants
 *               cover (a group: its agents while they were in it, its queues while linked;
 *               a queue or an extension: from the grant's start), plus their own extension;
 *               live = what the grants cover now; control = the grants with can_control.
 *   agent       history = their own extension from when it was given to them; live = own
 *               extension + the current members and queues of their extension's current
 *               group, as presence only; control = own extension. monitor_modes = [].
 *
 * A missing user gets the Python's fallback (supervisor, empty lists) with exists=false, so
 * callers can refuse it.
 */
export async function getUserScope(userId: number): Promise<UserScope> {
  let user: Row | null = null;
  try {
    user = await queryOne('SELECT id, username, extension, name, role, is_active FROM users WHERE id = ?', [userId]);
  } catch (e) {
    log.warning('Database error get_user_by_id: %s', e);
  }
  if (!user) {
    return {
      user_id: userId, exists: false, is_active: false, username: null, name: null, role: 'supervisor', extension: null,
      monitor_modes: ['listen'], allowed_agent_extensions: [], allowed_queue_names: [], live_agent_extensions: [], live_queue_names: [],
      history_windows: { ext: {}, queue: {}, queue_full: [] }, control_agent_extensions: [], presence_only: false,
    };
  }
  const role: Role = user.role === 'admin' || user.role === 'agent' ? user.role : 'supervisor';
  const extension: string | null = user.extension ? String(user.extension) : null;
  const base = {
    user_id: userId,
    exists: true,
    // users.is_active defaults to 1; NULL reads as inactive, as login's `user.get('is_active', 1)` did.
    is_active: Boolean(Number(user.is_active ?? 0)),
    username: user.username ?? null,
    name: user.name ?? null,
    role,
    extension,
  };
  if (role === 'admin') {
    return {
      ...base, monitor_modes: await userMonitorModes(userId), history_windows: null, control_agent_extensions: null, presence_only: false,
      allowed_agent_extensions: null, allowed_queue_names: null, live_agent_extensions: null, live_queue_names: null,
    };
  }
  let own: Record<string, Period[]> = {};
  try {
    own = await ownExtensionPeriods(userId, extension);
  } catch (e) {
    log.warning('Database error loading extension history: %s', e);
  }
  if (role === 'agent') {
    let team: [string[], string[]] = [[], []];
    try {
      team = await agentTeam(extension);
    } catch (e) {
      log.warning('Database error loading agent live scope: %s', e);
    }
    const mine = extension ? [extension] : [];
    return {
      ...base, monitor_modes: [], presence_only: true,
      history_windows: { ext: own, queue: {}, queue_full: [] },
      control_agent_extensions: mine,
      allowed_agent_extensions: Object.keys(own), allowed_queue_names: [],
      live_agent_extensions: [...mine, ...team[0].filter((e) => !mine.includes(e))], live_queue_names: team[1],
    };
  }
  let scope: LoadedScope = { history: { ext: own, queue: {}, queue_full: [] }, liveExts: Object.keys(own), liveQueues: [], controlExts: Object.keys(own) };
  try {
    scope = await grantScope(await userGrantRows(userId), own);
  } catch (e) {
    log.warning('Database error loading supervisor scope: %s', e);
  }
  return {
    ...base, monitor_modes: await userMonitorModes(userId), presence_only: false,
    history_windows: scope.history, control_agent_extensions: scope.controlExts,
    allowed_agent_extensions: Object.keys(scope.history.ext), allowed_queue_names: Object.keys(scope.history.queue),
    live_agent_extensions: scope.liveExts, live_queue_names: scope.liveQueues,
  };
}

/**
 * The supervision modes a user may use: none for an agent (agents never supervise, so the UI
 * offers them no Listen button and the WS refuses it), else the granted ones, at least listen.
 */
export function principalMonitorModes(scope: Pick<UserScope, 'role' | 'monitor_modes'>): string[] {
  if (scope.role === 'agent') return [];
  return scope.monitor_modes.length ? scope.monitor_modes : ['listen'];
}

/** Shape a loaded scope into the request principal. `username` is the token's claim when known. */
export function principalFromScope(scope: UserScope, username?: string | null): Principal {
  return {
    id: scope.user_id,
    username: username ?? scope.username ?? '',
    name: scope.name,
    role: scope.role,
    extension: scope.extension,
    monitor_modes: principalMonitorModes(scope),
    allowed_agent_extensions: scope.allowed_agent_extensions,
    allowed_queue_names: scope.allowed_queue_names,
    live_agent_extensions: scope.live_agent_extensions,
    live_queue_names: scope.live_queue_names,
    history_windows: scope.history_windows,
    control_agent_extensions: scope.control_agent_extensions,
    presence_only: scope.presence_only,
  };
}

/** The principal of a user id (null when the user is gone or deactivated). */
export async function principalFromUserId(userId: number, username?: string | null): Promise<Principal | null> {
  const scope = await getUserScope(userId);
  if (!scope.exists || !scope.is_active) return null;
  return principalFromScope(scope, username);
}

// ---------------------------------------------------------------------------
// Passwords (bcrypt, compatible with the $2b$ hashes Python's bcrypt wrote)
// ---------------------------------------------------------------------------

// bcrypt.gensalt()'s default work factor.
const BCRYPT_ROUNDS = 12;
const BCRYPT_HASH_RE = /^\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/** bcrypt.hashpw(password, gensalt()) -> a `$2b$12$...` string. */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

/**
 * bcrypt.checkpw. Takes (password, hash); a call written in the Python's
 * verify_user_password(hash, password) order is recognised and still works.
 * Never throws: an empty or malformed hash is simply a mismatch.
 */
export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  if (BCRYPT_HASH_RE.test(password || '') && !BCRYPT_HASH_RE.test(passwordHash || '')) {
    [password, passwordHash] = [passwordHash, password];
  }
  if (!password || !passwordHash) return false;
  try {
    return await bcrypt.compare(password, passwordHash);
  } catch (e) {
    log.debug('Password verify failed: %s', e);
    return false;
  }
}

/** verify_user_password(password_hash, password): the Python argument order. */
export function verifyUserPassword(passwordHash: string, password: string): Promise<boolean> {
  return verifyPassword(password, passwordHash);
}

// ---------------------------------------------------------------------------
// JWT (HS256, PyJWT-compatible)
// ---------------------------------------------------------------------------

export const JWT_ALGORITHM = 'HS256';
export const JWT_EXPIRE_HOURS = 24;
const DEV_SECRET = 'opdesk-dev-secret-change-in-production';

// The Python re-read the secret from the DB on every encode/decode. A few seconds of cache
// keeps that behaviour (a rotated secret applies almost at once) without a query per request.
const SECRET_CACHE_MS = 5_000;
let secretCache: { value: string; at: number } | null = null;
let warnedDevSecret = false;

/** _get_jwt_secret: DB setting JWT_SECRET, else env JWT_SECRET, else the dev default (warned). */
export async function getJwtSecret(): Promise<string> {
  if (secretCache && Date.now() - secretCache.at < SECRET_CACHE_MS) return secretCache.value;
  let secret = '';
  try {
    const row = await queryOne('SELECT setting_value FROM OpDesk_settings WHERE setting_key = ?', ['JWT_SECRET']);
    secret = String(row?.setting_value ?? '').trim();
  } catch (e) {
    log.warning('Database error getting setting JWT_SECRET: %s', e);
  }
  if (!secret) secret = env('JWT_SECRET', '').trim();
  if (!secret) {
    secret = DEV_SECRET;
    if (!warnedDevSecret) log.warning('JWT_SECRET not set; using default (set JWT_SECRET in production)');
    warnedDevSecret = true;
  }
  secretCache = { value: secret, at: Date.now() };
  return secret;
}

/** Tests only: forget the cached secret. */
export function resetJwtSecretCache(): void {
  secretCache = null;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function sign(input: string, secret: string): Buffer {
  return crypto.createHmac('sha256', secret).update(input).digest();
}

/** The claims OpDesk signs. */
export interface TokenClaims {
  sub: string;
  username: string;
  role: string;
  exp: number;
  iat: number;
  [k: string]: unknown;
}

/** Sign a JWT with an explicit secret (PyJWT's jwt.encode with HS256). */
export function encodeJwt(payload: Record<string, unknown>, secret: string): string {
  // PyJWT writes the header in this key order.
  const header = b64url(JSON.stringify({ alg: JWT_ALGORITHM, typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  return `${header}.${body}.${b64url(sign(`${header}.${body}`, secret))}`;
}

/**
 * Verify a JWT with an explicit secret (PyJWT's jwt.decode(algorithms=["HS256"])): signature,
 * `exp` (expired when exp <= now) and `nbf`. null on any failure.
 */
export function decodeJwt(token: string, secret: string, nowSecs = Date.now() / 1000): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!header || header.alg !== JWT_ALGORITHM) return null;
    const expected = sign(`${h}.${p}`, secret);
    const given = Buffer.from(s, 'base64url');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as unknown;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const claims = payload as Record<string, unknown>;
    if (claims.exp !== undefined) {
      if (typeof claims.exp !== 'number' || claims.exp <= nowSecs) return null;
    }
    if (claims.nbf !== undefined) {
      if (typeof claims.nbf !== 'number' || claims.nbf > nowSecs) return null;
    }
    if (claims.iat !== undefined && typeof claims.iat !== 'number') return null;
    return claims;
  } catch {
    return null;
  }
}

/** create_access_token(user): `{sub, username, role, exp: now+24h, iat: now}`. */
export async function createAccessToken(user: { id: number; username: string; role: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenClaims = {
    sub: String(user.id),
    username: user.username,
    role: user.role,
    exp: now + JWT_EXPIRE_HOURS * 3600,
    iat: now,
  };
  return encodeJwt(payload, await getJwtSecret());
}

/** decode_token: the verified claims, or null (bad signature, expired, garbage). */
export async function decodeAccessToken(token: string): Promise<TokenClaims | null> {
  if (!token) return null;
  return decodeJwt(token, await getJwtSecret()) as TokenClaims | null;
}

/**
 * A verified token -> its principal, or null. A `sub` that is not an integer (the Python
 * crashed with a 500) and a user that was deleted or deactivated since the token was issued
 * (the Python kept honouring it until exp) are both treated as an invalid token.
 */
async function principalFromToken(token: string): Promise<Principal | null> {
  const claims = await decodeAccessToken(token);
  if (!claims) return null;
  const sub = String(claims.sub ?? '');
  if (!/^\s*[+-]?\d+\s*$/.test(sub)) return null;
  const username = typeof claims.username === 'string' ? claims.username : null;
  return principalFromUserId(parseInt(sub, 10), username);
}

/** For the /ws handshake: a JWT -> principal, or null when it does not authenticate. */
export async function authenticateWsToken(token: unknown): Promise<Principal | null> {
  if (typeof token !== 'string' || !token.trim()) return null;
  try {
    return await principalFromToken(token.trim());
  } catch (e) {
    log.warning('WS token check failed: %s', e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Request principal
// ---------------------------------------------------------------------------

/** Where the guards leave the principal for the handler and the audit log (request.state). */
type WithPrincipal = Request & { principal?: Principal | null };

export function setPrincipal(req: Request, p: Principal): Principal {
  (req as WithPrincipal).principal = p;
  return p;
}

/** The principal the route's @Auth guard resolved (null on a public route). */
export function principalOf(req: Request): Principal | null {
  return (req as WithPrincipal).principal ?? null;
}

/** HTTPBearer(auto_error=False): the credentials of `Authorization: Bearer <x>` (scheme case-insensitive), or null. */
export function bearerCredentials(req: Request): string | null {
  const auth = String(req.headers?.authorization ?? '');
  const m = /^\s*bearer\s+(.+?)\s*$/i.exec(auth);
  return m ? m[1] : null;
}

/** _user_from_jwt: 401 "Not authenticated" without a bearer token, "Invalid or expired token" when it fails. */
async function userFromJwt(token: string | null): Promise<Principal> {
  if (!token) throw new HttpError(401, 'Not authenticated');
  const p = await principalFromToken(token);
  if (!p) throw new HttpError(401, 'Invalid or expired token');
  return p;
}

/**
 * get_current_user: require a valid JWT.
 *
 * DELIBERATELY JWT-ONLY -- it never consults extractApiKey(). That is the fail-closed property
 * of the API-key design: a machine key works only on routes explicitly wired with
 * requireScope()/requireApiKey(), so every other route is unreachable by a key (a key sent as
 * `Bearer opd_...` here fails as an invalid token).
 */
export async function getCurrentUser(req: Request): Promise<Principal> {
  return setPrincipal(req, await userFromJwt(bearerCredentials(req)));
}

/** require_admin */
export async function requireAdmin(req: Request): Promise<Principal> {
  const user = await getCurrentUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'Admin only');
  return user;
}

/** require_supervisor: admin or supervisor. */
export async function requireSupervisor(req: Request): Promise<Principal> {
  const user = await getCurrentUser(req);
  if (user.role !== 'admin' && user.role !== 'supervisor') throw new HttpError(403, 'Supervisor or admin required');
  return user;
}

// ---------------------------------------------------------------------------
// Login brute-force limiter (in memory, per client IP)
// ---------------------------------------------------------------------------

export const LOGIN_MAX_ATTEMPTS = 10; // failures before lockout
export const LOGIN_WINDOW_SECS = 300; // sliding window (5 min)
export const LOCKOUT_SECS = 600; // lockout duration (10 min)
const loginAttempts = new Map<string, number[]>(); // ip -> [timestamp, ...]
const loginLocked = new Map<string, number>(); // ip -> lockout_until

function nowSecs(): number {
  return Date.now() / 1000;
}

/** _check_login_rate_limit: 429 + Retry-After while the IP is locked out. */
export function checkLoginRateLimit(ip: string): void {
  const now = nowSecs();
  const until = loginLocked.get(ip);
  if (until !== undefined) {
    if (now < until) {
      const retryAfter = Math.trunc(until - now);
      throw new HttpError(429, `Too many failed login attempts. Try again in ${retryAfter}s.`, { 'Retry-After': String(retryAfter) });
    }
    loginLocked.delete(ip);
    loginAttempts.delete(ip);
  }
  loginAttempts.set(ip, (loginAttempts.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_SECS));
}

/** _record_login_failure: the 10th failure inside the window locks the IP for 600 s. */
export function recordLoginFailure(ip: string): void {
  const now = nowSecs();
  const attempts = loginAttempts.get(ip) || [];
  attempts.push(now);
  loginAttempts.set(ip, attempts);
  if (attempts.length >= LOGIN_MAX_ATTEMPTS) {
    loginLocked.set(ip, now + LOCKOUT_SECS);
    loginAttempts.delete(ip);
    log.warning('Login rate limit: %s locked out for %ss', ip, LOCKOUT_SECS);
  }
}

/** _clear_login_failures: a successful login forgets the IP. */
export function clearLoginFailures(ip: string): void {
  loginAttempts.delete(ip);
  loginLocked.delete(ip);
}

/** Tests only. */
export function resetLoginLimiter(): void {
  loginAttempts.clear();
  loginLocked.clear();
}

// ---------------------------------------------------------------------------
// API keys (machine-to-machine)
// ---------------------------------------------------------------------------
//
// Keys are `opd_` + 40 hex chars, stored as unsalted SHA-256 hex (`api_keys.key_hash`): the
// input is 160 bits of CSPRNG output used as a deterministic lookup key, so there is nothing for
// a salt or a work factor to defend. Presented as `X-API-Key: <key>` or `Authorization: Bearer
// opd_...` (the prefix disambiguates it from a JWT).

export const API_KEY_HEADER = 'X-API-Key';
export const API_KEY_PREFIX = 'opd_';

/**
 * Permission tokens a key can be granted. Every one gates at least one real route --
 * unreachable "reserved" scopes are deliberately not offered.
 */
export const ALL_PERMISSIONS = [
  'calls:read', // live calls, extensions, queues, AMI status
  'calls:write', // call origination (click-to-call)
  'cdr:read', // call history, journey, VAD, recordings
  'analytics:read', // dashboards, KPIs, CSV/XLSX export
  'extension-config:read', // key only: any user's SIP account (POST /api/extension-config/lookup)
  'contacts:read', // the phonebook (GET /api/contacts, /api/contacts/{id})
  'contacts:write', // push contacts in (POST /api/contacts, /api/contacts/bulk); never edit or delete
];

/** SHA-256 hex digest of a plaintext key (what is stored and looked up by). */
export function hashApiKey(plaintext: string): string {
  return crypto.createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

/** A new plaintext key: `opd_` + secrets.token_hex(20). Shown to the admin once. */
export function generateApiKey(): string {
  return API_KEY_PREFIX + crypto.randomBytes(20).toString('hex');
}

/** A presented API key from X-API-Key, or a Bearer token carrying the opd_ prefix; else null. */
export function extractApiKey(req: Request): string | null {
  const key = req.headers?.['x-api-key'];
  const raw = Array.isArray(key) ? key[0] : key;
  if (raw && raw.trim()) return raw.trim();
  const auth = String(req.headers?.authorization ?? '');
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token.startsWith(API_KEY_PREFIX)) return token;
  }
  return null;
}

/** The public metadata of a validated key. */
export interface ApiKeyMeta {
  id: number;
  name: string;
  key_prefix: string;
  scopes: string[];
  enabled: boolean;
}

/**
 * lookup_api_key: the key's metadata when it exists, is enabled and has not expired (both
 * enforced in SQL), else null. Stamps last_used_at on success.
 */
export async function resolveApiKey(plaintext: string): Promise<ApiKeyMeta | null> {
  if (!plaintext || !plaintext.startsWith(API_KEY_PREFIX)) return null;
  try {
    const row = await queryOne(
      'SELECT id, name, key_prefix, scopes, enabled FROM api_keys WHERE key_hash = ? AND enabled = 1 ' +
        'AND (expires_at IS NULL OR expires_at > NOW())',
      [hashApiKey(plaintext)],
    );
    if (!row) return null;
    await execute('UPDATE api_keys SET last_used_at = NOW() WHERE id = ?', [row.id]);
    return keyMeta(row);
  } catch (e) {
    log.warning('Error looking up API key: %s', e);
    return null;
  }
}

function keyMeta(row: Row): ApiKeyMeta {
  let scopes: unknown = [];
  try {
    scopes = JSON.parse(String(row.scopes || '[]'));
  } catch {
    scopes = [];
  }
  return {
    id: Number(row.id),
    name: String(row.name),
    key_prefix: String(row.key_prefix),
    scopes: Array.isArray(scopes) ? scopes.map(String) : [],
    enabled: Boolean(row.enabled),
  };
}

/** The principal of a key by id, while it is enabled, unexpired and holds cdr:read (a recording stream link); else null. */
export async function apikeyPrincipalById(id: number): Promise<Principal | null> {
  try {
    const row = await queryOne(
      'SELECT id, name, key_prefix, scopes, enabled FROM api_keys WHERE id = ? AND enabled = 1 AND (expires_at IS NULL OR expires_at > NOW())',
      [id],
    );
    if (!row) return null;
    const meta = keyMeta(row);
    return meta.scopes.includes('cdr:read') ? apikeyPrincipalScoped(meta) : null;
  } catch (e) {
    log.warning('Error looking up API key %s: %s', id, e);
    return null;
  }
}

/**
 * Shape a validated key into a principal: role admin and null scope lists so per-user row
 * filtering returns unrestricted data -- a machine credential is a system principal, not a
 * person. What it can reach is bounded by its scopes, not by this role.
 */
export function apikeyPrincipal(meta: ApiKeyMeta): Principal {
  return {
    id: null,
    username: `apikey:${meta.name}`,
    name: null,
    role: 'admin',
    extension: null,
    monitor_modes: ['listen', 'whisper', 'barge'],
    allowed_agent_extensions: null,
    allowed_queue_names: null,
    live_agent_extensions: null,
    live_queue_names: null,
    history_windows: null,
    control_agent_extensions: null,
    presence_only: false,
    api_key: true,
    api_key_id: meta.id,
    scopes: meta.scopes,
  };
}

/**
 * The key's principal with its data limit: a key the admin limited to some groups, queues or
 * extensions (scope_grants rows with api_key_id) sees only those, by the same rules as a
 * supervisor; a key without any is unrestricted. A database error denies everything.
 */
export async function apikeyPrincipalScoped(meta: ApiKeyMeta): Promise<Principal> {
  const p = apikeyPrincipal(meta);
  const none: LoadedScope = { history: { ext: {}, queue: {}, queue_full: [] }, liveExts: [], liveQueues: [], controlExts: [] };
  let scope: LoadedScope;
  try {
    const rows = await query('SELECT type, resource_key, can_control, effective_from FROM scope_grants WHERE api_key_id = ? AND effective_to IS NULL', [meta.id]);
    if (!Array.isArray(rows) || !rows.length) return p;
    scope = await grantScope(rows, {});
  } catch (e) {
    log.warning('Database error loading API key limits: %s', e);
    scope = none;
  }
  return {
    ...p,
    history_windows: scope.history,
    control_agent_extensions: scope.controlExts,
    allowed_agent_extensions: Object.keys(scope.history.ext),
    allowed_queue_names: Object.keys(scope.history.queue),
    live_agent_extensions: scope.liveExts,
    live_queue_names: scope.liveQueues,
  };
}

/** A presented key -> its principal: 401 when invalid or expired, 403 without `scope`. */
async function scopedKeyPrincipal(rawKey: string, scope: string): Promise<Principal> {
  const meta = await resolveApiKey(rawKey);
  if (!meta) throw new HttpError(401, 'Invalid or expired API key');
  if (!meta.scopes.includes(scope)) throw new HttpError(403, `API key missing required scope: ${scope}`);
  return apikeyPrincipalScoped(meta);
}

/** scopedKeyPrincipal, writing an invalid key to the security log (for fail2ban). */
async function keyPrincipalLogged(req: Request, rawKey: string, scope: string): Promise<Principal> {
  try {
    return await scopedKeyPrincipal(rawKey, scope);
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) void logAuthFailure('api-key', clientHost(req));
    throw e;
  }
}

/**
 * require_scope: the machine-reachable integration surface. An API key holding `scope`, or
 * any valid JWT (no role check: the read routes scope their rows by the caller, and any route
 * with a side effect adds its own check). A presented key wins over a JWT.
 */
export async function requireScope(req: Request, scope: string): Promise<Principal> {
  const rawKey = extractApiKey(req);
  const principal = rawKey ? await keyPrincipalLogged(req, rawKey, scope) : await userFromJwt(bearerCredentials(req));
  return setPrincipal(req, principal);
}

/**
 * require_api_key: key-only routes. Unlike requireScope a signed-in user is never let
 * through, whatever their role: these routes act on any user's data (another user's SIP
 * account), which only a machine credential an admin minted for that purpose may reach.
 */
export async function requireApiKey(req: Request, scope: string): Promise<Principal> {
  const rawKey = extractApiKey(req);
  if (!rawKey) throw new HttpError(401, 'API key required');
  return setPrincipal(req, await keyPrincipalLogged(req, rawKey, scope));
}

// ---------------------------------------------------------------------------
// Live scope refresh
// ---------------------------------------------------------------------------

/**
 * Re-resolve every open WebSocket's scope and send each connection whose visibility changed a
 * fresh `state_update`.
 *
 * Called after anything that changes who is in a group (group agents/queues/users, or a
 * user's role, extension or groups). A socket's scope is read once at connect; without this
 * the change would reach an already-open browser only after a reload. Never throws.
 */
export async function pushScopeRefresh(): Promise<void> {
  if (!runtime.manager.activeConnections.size) return;
  let changed;
  try {
    changed = await runtime.manager.refreshScopes(async (userId) => {
      const p = await principalFromUserId(userId);
      if (p) return scopeFromPrincipal(p);
      // Read the row again: only a user found deleted or deactivated loses the socket. A
      // database error must not sign everyone out, so it keeps the old scope.
      let row: Row | null;
      try {
        row = await queryOne('SELECT is_active FROM users WHERE id = ?', [userId]);
      } catch {
        return null;
      }
      return !row || !row.is_active ? { revoked: true } : null;
    });
  } catch (e) {
    log.warning('Could not refresh live scopes: %s', e);
    return;
  }
  const bridge = runtime.bridge;
  if (!changed.length || !bridge) return;
  for (const [ws, scope] of changed) {
    try {
      const state = await bridge.getCurrentState(liveExtensions(scope), liveQueues(scope));
      await runtime.manager.sendPersonal(ws, { type: 'state_update', data: filterLiveState(scope, state), timestamp: nowIso() });
    } catch (e) {
      log.warning('Could not push a refreshed state: %s', e);
    }
  }
}
