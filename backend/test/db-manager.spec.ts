/**
 * Unit tests for the db-manager sections (pbx, users, groups, platform, ops) with the
 * MySQL pool mocked: each test routes SQL text to canned rows and asserts on the
 * statements issued. The behaviours covered are the ones where OpDesk deliberately
 * differs from a naive port: null-vs-[] on a PBX read failure, opt-in pruning, the
 * '\n' binding hash, opd_ keys, system pause reasons, UPDATE-only PBX names.
 */

jest.mock('../src/db/pool', () => {
  const actual = jest.requireActual('../src/db/pool');
  return {
    ...actual,
    query: jest.fn(),
    queryOne: jest.fn(),
    execute: jest.fn(),
    withConnection: jest.fn(),
    withTransaction: jest.fn(),
    keysetPage: jest.fn(),
  };
});

import * as pool from '../src/db/pool';
import { setLogLevel } from '../src/core/logger';
import * as pbx from '../src/db/manager/pbx';
import * as users from '../src/db/manager/users';
import * as groups from '../src/db/manager/groups';
import * as scopeHistory from '../src/db/manager/scope-history';
import * as platform from '../src/db/manager/platform';
import * as ops from '../src/db/manager/ops';

const q = pool.query as jest.Mock;
const q1 = pool.queryOne as jest.Mock;
const ex = pool.execute as jest.Mock;
const withConn = pool.withConnection as jest.Mock;
const withTx = pool.withTransaction as jest.Mock;

const CONN = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(async () => undefined) };

type Handler = (params: unknown[]) => unknown;

/** Route every statement by regex; an unmatched statement fails the test loudly. */
function route(handlers: [RegExp, Handler][]): void {
  const pick = (sql: string, params: unknown[]) => {
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(params);
    throw new Error(`unexpected SQL: ${sql}`);
  };
  q.mockImplementation(async (sql: string, params: unknown[] = []) => pick(sql, params));
  q1.mockImplementation(async (sql: string, params: unknown[] = []) => pick(sql, params));
  ex.mockImplementation(async (sql: string, params: unknown[] = []) => pick(sql, params) ?? { affectedRows: 1, insertId: 1 });
}

function dbError(errno: number, message = 'db error'): Error {
  return Object.assign(new Error(message), { errno, sqlState: 'HY000', code: 'ER_X' });
}

const executed = () => ex.mock.calls.map((c) => String(c[0]));

beforeAll(() => setLogLevel('CRITICAL'));

beforeEach(() => {
  jest.resetAllMocks();
  withConn.mockImplementation(async (fn: (c: unknown) => unknown) => fn(CONN));
  withTx.mockImplementation(async (fn: (c: unknown) => unknown) => fn(CONN));
});

// ---------------------------------------------------------------------------
// pbx
// ---------------------------------------------------------------------------

describe('getExtensionsFromDb', () => {
  it('returns null when both the users and ps_endpoints reads fail', async () => {
    route([[/FROM users|FROM ps_endpoints/, () => { throw dbError(1146); }]]);
    expect(await pbx.getExtensionsFromDb()).toBeNull();
  });

  it('returns [] (a read that worked) when users is empty and ps_endpoints is missing', async () => {
    route([
      [/FROM users/, () => []],
      [/FROM ps_endpoints/, () => { throw dbError(1146); }],
    ]);
    expect(await pbx.getExtensionsFromDb()).toEqual([]);
  });

  it('returns null when the connection itself fails', async () => {
    withConn.mockRejectedValue(dbError(2003, 'connect ECONNREFUSED'));
    expect(await pbx.getExtensionsFromDb()).toBeNull();
  });

  it('falls back to numeric ps_endpoints ids when users has none', async () => {
    route([
      [/FROM users/, () => { throw dbError(1146); }],
      [/FROM ps_endpoints/, () => [{ id: '1001' }, { id: 1002 }]],
    ]);
    expect(await pbx.getExtensionsFromDb()).toEqual(['1001', '1002']);
  });
});

describe('getExtensionNamesFromDb', () => {
  it('tops users.name up from ps_endpoints per extension', async () => {
    route([
      [/FROM users/, () => [{ extension: '1001', name: 'Alice' }, { extension: '1002', name: '' }]],
      [/FROM ps_endpoints/, () => [{ id: '1001', description: 'Other' }, { id: '1002', description: 'Bob' }]],
    ]);
    expect(await pbx.getExtensionNamesFromDb()).toEqual({ '1001': 'Alice', '1002': 'Bob' });
  });
});

describe('getExtensionNamesFromDb: ps_endpoints.callerid', () => {
  it('takes the name from the caller ID first, then users.name, then description', async () => {
    route([
      [/SELECT id, callerid FROM ps_endpoints/, () => [
        { id: '1001', callerid: '"Alice Smith" <1001>' },
        { id: '1002', callerid: 'Bob Jones <1002>' },
        { id: '1003', callerid: '<1003>' },
        { id: '1004', callerid: '1004' },
        { id: '1005', callerid: null },
      ]],
      [/FROM users/, () => [{ extension: '1001', name: 'Other' }, { extension: '1003', name: 'Carol' }]],
      [/SELECT id, description FROM ps_endpoints/, () => [{ id: '1004', description: 'Dave' }, { id: '1005', description: '' }]],
    ]);
    expect(await pbx.getExtensionNamesFromDb()).toEqual({
      '1001': 'Alice Smith', '1002': 'Bob Jones', '1003': 'Carol', '1004': 'Dave',
    });
  });

  it('nameFromCallerId: a name only when there is one', () => {
    expect(pbx.nameFromCallerId('"Alice Smith" <1001>', '1001')).toBe('Alice Smith');
    expect(pbx.nameFromCallerId('  Front Desk  <200> ', '200')).toBe('Front Desk');
    expect(pbx.nameFromCallerId('Reception', '200')).toBe('Reception');
    expect(pbx.nameFromCallerId('<200>', '200')).toBe('');
    expect(pbx.nameFromCallerId('200', '200')).toBe('');
    expect(pbx.nameFromCallerId('"" <200>', '200')).toBe('');
    expect(pbx.nameFromCallerId('+1 256-555-0100 <200>', '200')).toBe('');
    expect(pbx.nameFromCallerId(undefined, '200')).toBe('');
  });
});

describe('setExtensionNameInPbx', () => {
  it('only ever UPDATEs asterisk.users (never inserts a bare row)', async () => {
    route([[/^UPDATE users SET name/, () => ({ affectedRows: 0 })]]);
    expect(await pbx.setExtensionNameInPbx('1001', 'Alice')).toBe(0);
    expect(executed()).toEqual(['UPDATE users SET name = ? WHERE extension = ?']);
    expect(ex.mock.calls[0][2]).toBe('pbx');
  });
});

describe('setExtensionWebrtc', () => {
  afterEach(() => pbx.setSipReloader(undefined as unknown as null));

  it('returns false when no OpDesk user has the extension', async () => {
    route([[/SELECT 1 AS found FROM users/, () => null]]);
    expect(await pbx.setExtensionWebrtc('1001', true, 'FreePBX')).toBe(false);
    expect(ex).not.toHaveBeenCalled();
  });

  it('FreePBX: updates the four keywords, maps certman and reloads when something changed', async () => {
    const reload = jest.fn();
    pbx.setSipReloader(reload);
    route([
      [/SELECT 1 AS found FROM users/, () => ({ found: 1 })],
      [/^UPDATE users SET webrtc/, () => ({ affectedRows: 0 })],
      [/^UPDATE sip SET data/, () => ({ affectedRows: 1 })],
      [/^REPLACE INTO certman_mapping/, () => ({ affectedRows: 1 })],
    ]);
    expect(await pbx.setExtensionWebrtc('1001', true, 'FreePBX')).toBe(true);
    const keywords = ex.mock.calls.filter((c) => /^UPDATE sip/.test(c[0])).map((c) => c[1][2]);
    expect(keywords).toEqual(['rtcp_mux', 'avpf', 'icesupport', 'media_encryption']);
    expect(reload).toHaveBeenCalledWith('FreePBX');
  });

  it('FreePBX without certman_mapping still succeeds', async () => {
    pbx.setSipReloader(null);
    route([
      [/SELECT 1 AS found FROM users/, () => ({ found: 1 })],
      [/^UPDATE users SET webrtc/, () => ({ affectedRows: 1 })],
      [/^UPDATE sip SET data/, () => ({ affectedRows: 1 })],
      [/certman_mapping/, () => { throw dbError(1146); }],
    ]);
    expect(await pbx.setExtensionWebrtc('1001', false, 'FreePBX')).toBe(true);
  });

  it('Issabel: inserts missing keyword rows with its own spellings and codec order', async () => {
    pbx.setSipReloader(null);
    route([
      [/SELECT 1 AS found FROM users/, () => ({ found: 1 })],
      [/^UPDATE users SET webrtc/, () => ({ affectedRows: 1 })],
      [/SELECT 1 AS found FROM sip/, () => null],
      [/^INSERT INTO sip/, () => ({ affectedRows: 1 })],
    ]);
    expect(await pbx.setExtensionWebrtc('1001', true, 'Issabel')).toBe(true);
    const inserted = Object.fromEntries(ex.mock.calls.filter((c) => /^INSERT INTO sip/.test(c[0])).map((c) => [c[1][1], c[1][2]]));
    expect(inserted.allow).toBe('ulaw,alaw,g722,gsm,vp9,vp8,h264,opus');
    expect(inserted.ice_support).toBe('yes');
    expect(inserted.use_avpf).toBe('yes');
    expect(inserted.transport).toBe('transport-wss');
    expect(executed().some((s) => /certman/.test(s))).toBe(false);
  });
});

describe('getPbxDefaultCodecs', () => {
  it('reads FreePBX priorities in order', async () => {
    route([[/kvstore_Sipsettings/, () => ({ val: '{"alaw": 2, "opus": 1, "ulaw": 3}' })]]);
    expect(await pbx.getPbxDefaultCodecs()).toEqual(['opus', 'alaw', 'ulaw']);
  });

  it('is [] on Issabel (no kvstore table) and null on a real outage', async () => {
    route([[/kvstore_Sipsettings/, () => { throw dbError(1146); }]]);
    expect(await pbx.getPbxDefaultCodecs()).toEqual([]);
    route([[/kvstore_Sipsettings/, () => { throw dbError(2013); }]]);
    expect(await pbx.getPbxDefaultCodecs()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// users
// ---------------------------------------------------------------------------

describe('authenticateUser', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 7,
    username: 'alice',
    extension: '1001',
    name: 'Alice A',
    role: 'agent',
    is_active: 1,
    password_hash: '',
    ...over,
  });

  it('accepts a Python $2b$ hash, falls back to the extension, returns name and stamps the login', async () => {
    const hash = await users.hashUserPassword('s3cret');
    route([
      [/WHERE username = \?/, () => null],
      [/WHERE extension = \?/, () => row({ password_hash: hash.replace(/^\$2a\$/, '$2b$') })],
      [/^UPDATE users SET last_login_at/, () => ({ affectedRows: 1 })],
    ]);
    expect(await users.authenticateUser(' 1001 ', 's3cret')).toEqual({
      id: 7,
      username: 'alice',
      extension: '1001',
      name: 'Alice A',
      role: 'agent',
    });
    expect(executed()).toContain('UPDATE users SET last_login_at = NOW() WHERE id = ?');
  });

  it('refuses inactive accounts and wrong passwords', async () => {
    const hash = await users.hashUserPassword('s3cret');
    route([[/WHERE username = \?/, () => row({ password_hash: hash, is_active: 0 })]]);
    expect(await users.authenticateUser('alice', 's3cret')).toBeNull();
    route([[/WHERE username = \?/, () => row({ password_hash: hash })]]);
    expect(await users.authenticateUser('alice', 'nope')).toBeNull();
  });
});

describe('createUser', () => {
  it('refuses a duplicate username without inserting', async () => {
    route([[/WHERE username = \?/, () => ({ id: 1 })]]);
    expect(await users.createUser('alice', 'pw')).toBeNull();
    expect(ex).not.toHaveBeenCalled();
  });

  it('stores a bcrypt hash, defaults the role, and sets the monitor modes', async () => {
    route([
      [/WHERE (username|extension) = \?/, () => null],
      [/^INSERT INTO users/, () => ({ insertId: 42, affectedRows: 1 })],
      [/user_monitor_modes/, () => ({ affectedRows: 1 })],
      [/FROM user_extension_history/, () => []],
      [/^INSERT INTO user_extension_history/, () => ({ affectedRows: 1 })],
    ]);
    expect(await users.createUser(' bob ', 'pw', { role: 'nonsense', extension: ' 1005 ' })).toBe(42);
    // Who held the extension from when: the new user, from now.
    const held = ex.mock.calls.find((c) => /^INSERT INTO user_extension_history/.test(c[0]));
    expect(held[1].slice(0, 2)).toEqual([42, '1005']);
    const ins = ex.mock.calls.find((c) => /^INSERT INTO users/.test(c[0]));
    expect(ins[1][0]).toBe('bob');
    expect(ins[1][1]).toBe('1005');
    expect(String(ins[1][2])).toMatch(/^\$2[aby]\$12\$/);
    expect(ins[1][4]).toBe('supervisor');
    const modes = ex.mock.calls.filter((c) => /^INSERT INTO user_monitor_modes/.test(c[0])).map((c) => c[1][1]);
    expect(modes).toEqual(['listen']);
  });
});

// ---------------------------------------------------------------------------
// groups
// ---------------------------------------------------------------------------

describe('getGroupsList', () => {
  it('returns the current agents, queues, supervisors and carried-over conflicts of every group not archived', async () => {
    route([
      [/SELECT id, name FROM groups WHERE archived_at IS NULL/, () => [{ id: 1, name: 'A' }, { id: 2, name: 'B' }]],
      [/FROM agent_group_history h WHERE h.group_id IN/, () => [{ group_id: 1, agent_ext: '1001', open_count: 1 }, { group_id: 1, agent_ext: '1002', open_count: 2 }]],
      [/FROM queue_group_history h/, () => [{ group_id: 2, queue_extension: '600', queue_name: 'Sales' }]],
      [/FROM scope_grants/, () => [{ group_id: 1, user_id: 9, can_control: 0 }]],
    ]);
    expect(await groups.getGroupsList()).toEqual([
      { id: 1, name: 'A', agent_extensions: ['1001', '1002'], queues: [], supervisors: [{ user_id: 9, can_control: false }], conflicts: ['1002'] },
      { id: 2, name: 'B', agent_extensions: [], queues: [{ extension: '600', queue_name: 'Sales' }], supervisors: [], conflicts: [] },
    ]);
  });
});

// ---------------------------------------------------------------------------
// dated scope
// ---------------------------------------------------------------------------

describe('moveAgent', () => {
  it('closes the open membership and opens the new one at the same moment, in one transaction', async () => {
    route([
      [/SELECT id, group_id FROM agent_group_history WHERE agent_ext = \? AND effective_to IS NULL FOR UPDATE/, () => [{ id: 3, group_id: 1 }]],
      [/./, () => ({ affectedRows: 1 })],
    ]);
    expect(await scopeHistory.moveAgent('1001', 2, 7)).toBe(true);
    expect(withTx).toHaveBeenCalledTimes(1);
    const close = ex.mock.calls.find((c) => /^UPDATE agent_group_history SET effective_to/.test(c[0]));
    const open = ex.mock.calls.find((c) => /^INSERT INTO agent_group_history/.test(c[0]));
    expect(open[1].slice(0, 2)).toEqual(['1001', 2]);
    expect(open[1][3]).toBe(7);
    expect(close[1][0]).toBe(open[1][2]); // effective_to of the old row == effective_from of the new
  });

  it('to no group: only closes', async () => {
    route([[/FOR UPDATE/, () => [{ id: 3, group_id: 1 }]], [/./, () => ({ affectedRows: 1 })]]);
    await scopeHistory.moveAgent('1001', null);
    expect(executed().some((x) => x.startsWith('INSERT INTO agent_group_history'))).toBe(false);
    expect(executed().some((x) => x.startsWith('UPDATE agent_group_history'))).toBe(true);
  });

  it('already there: nothing changes (no new period)', async () => {
    route([[/FOR UPDATE/, () => [{ id: 3, group_id: 2 }]], [/./, () => ({ affectedRows: 1 })]]);
    await scopeHistory.moveAgent('1001', 2);
    expect(ex).not.toHaveBeenCalled();
  });

  it('an agent carried over in two groups ends up in exactly one', async () => {
    route([[/FOR UPDATE/, () => [{ id: 3, group_id: 1 }, { id: 4, group_id: 2 }]], [/./, () => ({ affectedRows: 1 })]]);
    await scopeHistory.moveAgent('1001', 2);
    expect(executed().filter((x) => x.startsWith('UPDATE agent_group_history')).length).toBe(1);
    expect(executed().filter((x) => x.startsWith('INSERT INTO agent_group_history')).length).toBe(1);
  });
});

describe('setGroupQueues', () => {
  it('closes the links taken out, opens the new ones (default skipped), keeps the rest', async () => {
    route([
      [/SELECT queue_extension FROM queue_group_history/, () => [{ queue_extension: '600' }, { queue_extension: '602' }]],
      [/./, () => ({ affectedRows: 1 })],
    ]);
    expect(await scopeHistory.setGroupQueues(3, ['600', 'default', ' ', 601])).toBe(true);
    expect(withTx).toHaveBeenCalledTimes(1);
    const opened = ex.mock.calls.filter((c) => /^INSERT INTO queue_group_history/.test(c[0])).map((c) => c[1][0]);
    const closed = ex.mock.calls.filter((c) => /^UPDATE queue_group_history/.test(c[0])).map((c) => c[1][2]);
    expect(opened).toEqual(['601']);
    expect(closed).toEqual(['602']);
  });

  it('returns false when a write fails', async () => {
    route([[/SELECT queue_extension/, () => []], [/^INSERT INTO queues/, () => ({ affectedRows: 1 })], [/^INSERT INTO queue_group_history/, () => { throw dbError(1452); }]]);
    expect(await scopeHistory.setGroupQueues(3, ['600'])).toBe(false);
  });
});

describe('setGrants', () => {
  it('diffs: removed grants end, new ones start, a can_control change is made in place', async () => {
    route([
      [/SELECT id, type, resource_key, can_control FROM scope_grants WHERE user_id = \?/, () => [
        { id: 1, type: 'group', resource_key: '2', can_control: 1 },
        { id: 2, type: 'queue', resource_key: '600', can_control: 1 },
      ]],
      [/./, () => ({ affectedRows: 1 })],
    ]);
    const ok = await scopeHistory.setGrants({ userId: 9 }, [
      { type: 'group', key: '2', can_control: false },
      { type: 'extension', key: '1001', can_control: true },
    ]);
    expect(ok).toBe(true);
    expect(ex.mock.calls.find((c) => /SET can_control/.test(c[0]))[1]).toEqual([0, 1]);
    expect(ex.mock.calls.find((c) => /SET effective_to = \? WHERE id = \?/.test(c[0]))[1][1]).toBe(2);
    const ins = ex.mock.calls.find((c) => /^INSERT INTO scope_grants \(user_id/.test(c[0]));
    expect(ins[1].slice(0, 4)).toEqual([9, 'extension', '1001', 1]);
  });

  it('parseGrants drops unknown types and blanks, defaults can_control on', () => {
    expect(scopeHistory.parseGrants([{ type: 'group', key: 2 }, { type: 'x', key: '1' }, { type: 'queue', key: ' ' }, null, { type: 'extension', key: '9', can_control: false }])).toEqual([
      { type: 'group', key: '2', can_control: true },
      { type: 'extension', key: '9', can_control: false },
    ]);
  });
});

describe('archiveGroup', () => {
  it('is refused while the group still has agents', async () => {
    route([[/FROM groups WHERE id = \? AND archived_at IS NULL FOR UPDATE/, () => ({ id: 5, name: 'Sales' })], [/COUNT\(\*\) AS n FROM agent_group_history/, () => ({ n: 2 })]]);
    expect(await scopeHistory.archiveGroup(5)).toBe('has_agents');
    expect(ex).not.toHaveBeenCalled();
  });

  it('ends its queue links and supervisor grants, keeps its history, frees its name', async () => {
    route([
      [/FROM groups WHERE id = \? AND archived_at IS NULL FOR UPDATE/, () => ({ id: 5, name: 'Sales' })],
      [/COUNT\(\*\) AS n/, () => ({ n: 0 })],
      [/./, () => ({ affectedRows: 1 })],
    ]);
    expect(await scopeHistory.archiveGroup(5)).toBe('ok');
    expect(executed().some((x) => x.startsWith('UPDATE queue_group_history SET effective_to'))).toBe(true);
    expect(executed().some((x) => x.startsWith("UPDATE scope_grants SET effective_to = ? WHERE type = 'group'"))).toBe(true);
    expect(ex.mock.calls.find((c) => /^UPDATE groups SET archived_at/.test(c[0]))[1][1]).toBe('Sales (archived #5)');
    expect(executed().some((x) => /DELETE/.test(x))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// platform
// ---------------------------------------------------------------------------

describe('sipPushBindingHash', () => {
  it("joins with '\\n' exactly as the stored hashes were computed", () => {
    // hashlib.sha256('\n'.join((ext, provider, prid, param or ''))) from Python.
    expect(platform.sipPushBindingHash('1001', 'fcm', 'tok123', null)).toBe(
      '43fc86277ff654b2db885605e4d816a2ce2c67b713a7d24455b19bfddb776430',
    );
    expect(platform.sipPushBindingHash('1001', 'apns', 'tok123', 'com.app.voip')).toBe(
      '3bf52006699f061a3d8085367426b56549a1d2362a4aafd955d9420480d8faee',
    );
  });
});

describe('listSipPushBindings', () => {
  it('accepts the positional extension and adds no LIMIT', async () => {
    route([[/FROM sip_push_bindings/, () => []]]);
    await platform.listSipPushBindings('1001');
    expect(q.mock.calls[0][0]).toMatch(/WHERE extension = \? ORDER BY last_seen_at DESC$/);
    expect(q.mock.calls[0][1]).toEqual(['1001']);
    await platform.listSipPushBindings({ limit: 10 });
    expect(q.mock.calls[1][0]).toMatch(/LIMIT \?$/);
  });
});

describe('API keys', () => {
  it('creates opd_ keys with a 12-char prefix, a SHA-256 hash and Python-formatted scopes', async () => {
    let inserted: unknown[] = [];
    route([
      [/^INSERT INTO api_keys/, (p) => {
        inserted = p;
        return { insertId: 3, affectedRows: 1 };
      }],
      [/FROM api_keys WHERE id = \?/, () => ({
        id: 3, name: 'n', key_prefix: inserted[1], key_hash: inserted[2], scopes: inserted[3], enabled: 1,
        created_by: 1, last_used_at: null, expires_at: new Date(2027, 0, 2, 0, 0, 0), created_at: new Date(2026, 9, 25, 12, 0, 0),
      })],
    ]);
    const key = await platform.createApiKey('n', ['cdr:read', 'calls:write'], { createdBy: 1, expiresAt: '2027-01-02' });
    expect(key?.key).toMatch(/^opd_[0-9a-f]{40}$/);
    expect(inserted[1]).toBe(String(key?.key).slice(0, 12));
    expect(inserted[2]).toBe(platform.hashApiKey(String(key?.key)));
    expect(inserted[3]).toBe('["cdr:read", "calls:write"]');
    expect(inserted[5]).toBe('2027-01-02 00:00:00');
    expect(key).toMatchObject({ enabled: true, scopes: ['cdr:read', 'calls:write'], expires_at: '2027-01-02T00:00:00' });
    expect(key).not.toHaveProperty('key_hash');
  });

  it('lookupApiKey ignores keys without the opd_ prefix', async () => {
    expect(await platform.lookupApiKey('xyz_abc')).toBeNull();
    expect(q1).not.toHaveBeenCalled();
    expect(platform.hashApiKey('opd_abc')).toBe('e8fbcfc9302f56dc7a8ce34de28dded9e69024d6618eac1aa8491129ecce08e7');
  });

  it('normalizeExpiry handles dates, ISO datetimes and blanks', () => {
    expect(platform.normalizeExpiry('2027-01-02T10:11:12.345Z')).toBe('2027-01-02 10:11:12');
    expect(platform.normalizeExpiry('2027-01-02')).toBe('2027-01-02 00:00:00');
    expect(platform.normalizeExpiry('  ')).toBeNull();
  });
});

describe('webhook deliveries', () => {
  it('lists newest first with a lookahead row for has_more and a clamped limit', async () => {
    route([[/FROM webhook_deliveries/, (p) => {
      expect(p[p.length - 1]).toBe(201); // limit clamped to 200, +1 lookahead
      return Array.from({ length: 201 }, (_, i) => ({ id: 300 - i, success: 1, truncated: 0, created_at: new Date(2026, 0, 1) }));
    }]]);
    const [rows, more] = await platform.listWebhookDeliveries({ limit: 999, afterId: 301, dateTo: '2026-01-31' });
    expect(rows).toHaveLength(200);
    expect(more).toBe(true);
    expect(rows[0]).toMatchObject({ success: true, truncated: false, created_at: '2026-01-01T00:00:00' });
    expect(q.mock.calls[0][0]).toMatch(/created_at < DATE_ADD\(\?, INTERVAL 1 DAY\) AND id < \?/);
  });

  it('clips oversized bodies and flags a clipped request body', async () => {
    route([[/^INSERT INTO webhook_deliveries/, () => ({ insertId: 9, affectedRows: 1 })]]);
    const big = 'x'.repeat(platform.DELIVERY_BODY_MAX + 5);
    expect(await platform.insertWebhookDelivery({ url: 'https://crm/x', request_body: big, call_id: 'L1' })).toBe(9);
    const [sql, p] = ex.mock.calls[0];
    const cols = /\(([^)]*)\) VALUES/.exec(String(sql))![1].split(', ');
    const at = (c: string) => p[cols.indexOf(c)];
    expect(at('call_id')).toBe('L1');
    expect(String(at('request_body')).endsWith('…[truncated]')).toBe(true);
    expect(at('truncated')).toBe(1);
    // An untracked attempt is a finished row: failed, one attempt, no retry budget.
    expect([at('status'), at('attempts'), at('max_attempts')]).toEqual(['failed', 1, 1]);
  });

  it('enqueues a pending row under a lease with a fresh idempotency key; a clipped body gets one attempt', async () => {
    route([[/^INSERT INTO webhook_deliveries/, () => ({ insertId: 21, affectedRows: 1 })]]);
    const queued = await platform.enqueueWebhookDelivery({ url: 'https://crm/x', requestBody: '{}', maxAttempts: 5, triggerKind: 'wrapup' });
    expect(queued).toEqual({ id: 21, delivery_uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    const [sql, p] = ex.mock.calls[0];
    expect(sql).toMatch(/next_attempt_at\) VALUES \(.*DATE_ADD\(NOW\(\), INTERVAL \? SECOND\)\)$/);
    expect(p.slice(-5)).toEqual([queued!.delivery_uuid, 'pending', 0, 5, platform.DELIVERY_LEASE_SECONDS]);
    expect(p).toContain('wrapup');
    await platform.enqueueWebhookDelivery({ url: 'https://crm/x', requestBody: 'x'.repeat(platform.DELIVERY_BODY_MAX + 1), maxAttempts: 5 });
    expect(ex.mock.calls[1][1].slice(-2)).toEqual([1, platform.DELIVERY_LEASE_SECONDS]);
    ex.mockRejectedValueOnce(dbError(1054, "Unknown column 'delivery_uuid'"));
    expect(await platform.enqueueWebhookDelivery({ url: 'x' })).toBeNull();
  });

  it('claims due rows in one transaction: lock, count the attempt, lease, re-read', async () => {
    withTx.mockImplementation(async (fn: (c: unknown) => unknown) => fn(CONN));
    route([
      [/^SELECT id FROM webhook_deliveries WHERE status = 'pending'.*FOR UPDATE$/, () => [{ id: 4 }, { id: 5 }]],
      [/^UPDATE webhook_deliveries SET attempts = attempts \+ 1/, () => ({ affectedRows: 2 })],
      [/^SELECT .*request_body.* FROM webhook_deliveries WHERE id IN \(\?, \?\)/, () => [{ id: 4, success: 0, truncated: 0 }]],
    ]);
    expect(await platform.claimWebhookDeliveries(500)).toEqual([{ id: 4, success: false, truncated: false }]);
    expect(q.mock.calls[0][1]).toEqual([200]);
    expect(ex.mock.calls[0][1]).toEqual([platform.DELIVERY_LEASE_SECONDS, 4, 5]);
    expect(ex.mock.calls[0][2]).toBe(CONN);
    withTx.mockRejectedValueOnce(dbError(1146));
    expect(await platform.claimWebhookDeliveries()).toEqual([]);
  });

  it('marks an attempt: delivered, pending with a backoff, abandoned or failed', async () => {
    route([[/^UPDATE webhook_deliveries/, () => ({ affectedRows: 1 })]]);
    await platform.markWebhookDeliveryAttempt(7, { delivered: true, statusCode: 200, countAttempt: true });
    await platform.markWebhookDeliveryAttempt(7, { delivered: false, statusCode: 503, error: 'busy', retryIn: 120, retryable: true });
    await platform.markWebhookDeliveryAttempt(7, { delivered: false, statusCode: 500, retryable: true });
    await platform.markWebhookDeliveryAttempt(7, { delivered: false, statusCode: 422, retryable: false });
    const calls = ex.mock.calls.map(([sql, p]) => [String(sql), p as unknown[]]);
    expect(calls[0][0]).toMatch(/^UPDATE webhook_deliveries SET attempts = attempts \+ 1, status = \?.*next_attempt_at = NULL, delivered_at = NOW\(\)/);
    expect(calls[0][1][0]).toBe('delivered');
    expect(calls[1][0]).toMatch(/next_attempt_at = DATE_ADD\(NOW\(\), INTERVAL \? SECOND\), delivered_at = NULL/);
    expect(calls[1][1]).toEqual(['pending', 0, 503, null, 'busy', null, 120, 7]);
    expect(calls[2][1][0]).toBe('abandoned');
    expect(calls[3][1][0]).toBe('failed');
    expect(calls[1][0]).not.toMatch(/attempts = attempts/);
  });

  it('requeue never revives a delivered or clipped row; prune never drops a pending one', async () => {
    route([
      [/^UPDATE webhook_deliveries SET status = 'pending'/, () => ({ affectedRows: 0 })],
      [/^DELETE FROM webhook_deliveries/, () => ({ affectedRows: 3 })],
    ]);
    expect(await platform.requeueWebhookDelivery(9)).toBe(false);
    expect(executed()[0]).toMatch(/WHERE id = \? AND status <> 'delivered' AND truncated = 0$/);
    expect(ex.mock.calls[0][1]).toEqual([3, 9]);
    expect(await platform.pruneWebhookDeliveries(10)).toBe(3);
    expect(executed()[1]).toMatch(/WHERE status <> 'pending' AND created_at </);
  });

  it('status filter, zero-filled counts, and facets that ignore their own filter', async () => {
    route([
      [/^SELECT status, COUNT/, () => [{ status: 'failed', n: 2 }, { status: 'bogus', n: 1 }]],
      [/^SELECT status AS v/, () => [{ v: 'failed', n: 2 }, { v: 'pending', n: 1 }]],
      [/^SELECT call_type AS v/, () => [{ v: 'inbound', n: 3 }, { v: null, n: 1 }]],
      [/^SELECT id, created_at/, () => []],
    ]);
    expect(await platform.webhookDeliveryCounts()).toEqual({ pending: 0, delivered: 0, failed: 2, abandoned: 0 });
    const facets = await platform.webhookDeliveryFacets({ status: 'failed', callType: 'inbound' });
    expect(facets).toEqual({ status: { failed: 2, pending: 1 }, call_type: { inbound: 3 } });
    const sqls = q.mock.calls.map((c) => [String(c[0]), c[1]]);
    expect(sqls[1]).toEqual([expect.stringMatching(/WHERE call_type = \? GROUP BY status$/), ['inbound']]);
    expect(sqls[2]).toEqual([expect.stringMatching(/WHERE status = \? GROUP BY call_type$/), ['failed']]);
    await platform.listWebhookDeliveries({ status: 'unresolved', search: '10%' });
    expect(String(q.mock.calls[3][0])).toMatch(/status IN \('pending', 'failed', 'abandoned'\)/);
    expect(q.mock.calls[3][1]).toContain('%10\\%%');
  });
});

describe('contacts', () => {
  it('pages alphabetically with a (name, id) keyset and searches the number by its digits', async () => {
    const ks = (pool.keysetPage as jest.Mock).mockResolvedValue({ items: [{ id: 1 }], next_cursor: 'c' });
    expect(await platform.contactsPage({ search: '+20 100', limit: 2, cursor: 'x' })).toEqual({ items: [{ id: 1 }], next_cursor: 'c' });
    expect(ks).toHaveBeenCalledWith(
      'app',
      expect.stringContaining('external_id, source_system'),
      'contacts',
      ['(name LIKE ? OR company LIKE ? OR phone LIKE ? OR phone_key LIKE ?)'],
      ['%+20 100%', '%+20 100%', '%+20 100%', '%20100%'],
      'name ASC, id ASC',
      ['name', 'id'],
      2,
      'x',
    );
    await platform.contactsPage({ search: 'ali_' });
    expect(ks.mock.calls[1][3]).toEqual(['(name LIKE ? OR company LIKE ? OR phone LIKE ?)']);
    expect(ks.mock.calls[1][4]).toEqual(['%ali\\_%', '%ali\\_%', '%ali\\_%']);
    ks.mockRejectedValueOnce(new Error('down'));
    expect(await platform.contactsPage()).toEqual({ items: [], next_cursor: null });
  });

  it('upsert: precedence manual > api > crm, external id before number, a taken number is a skip', async () => {
    let existing: Record<string, unknown> | null = null;
    route([
      [/^SELECT .* FROM contacts WHERE source_system=\? AND external_id=\?/, () => null],
      [/^SELECT .* FROM contacts WHERE phone_key=\?/, () => existing],
      [/^INSERT INTO contacts/, () => ({ insertId: 11, affectedRows: 1 })],
      [/^UPDATE contacts/, () => ({ affectedRows: 1 })],
    ]);
    expect(await platform.contactUpsert('A', '1', '1', { source: 'api', externalId: 'e', sourceSystem: 'hub' })).toEqual({
      id: 11,
      action: 'created',
      error: null,
    });
    existing = { id: 4, source: 'manual' };
    expect(await platform.contactUpsert('A', '1', '1', { source: 'api' })).toEqual({
      id: 4,
      action: 'skipped',
      error: "existing contact is source 'manual'",
    });
    existing = { id: 4, source: 'crm' };
    expect(await platform.contactUpsert('A', '1', '1', { source: 'api' })).toEqual({ id: 4, action: 'updated', error: null });
    existing = { id: 4, source: 'api' };
    expect(await platform.contactUpsert('A', '1', '1', { source: 'manual' })).toMatchObject({ action: 'updated' });
    ex.mockRejectedValueOnce(dbError(1062, 'Duplicate entry'));
    expect(await platform.contactUpsert('A', '1', '1', { source: 'manual' })).toEqual({
      id: null,
      action: 'skipped',
      error: 'phone number belongs to another contact',
    });
  });
});

describe('getSetting', () => {
  it('returns the fallback for a missing or empty value', async () => {
    route([[/FROM OpDesk_settings/, () => ({ setting_value: '' })]]);
    expect(await platform.getSetting('X', 'dflt')).toBe('dflt');
    route([[/FROM OpDesk_settings/, () => null]]);
    expect(await platform.getSetting('X')).toBeNull();
  });
});

describe('pruneStaleDeviceTokens', () => {
  it('prunes device tokens and RFC 8599 bindings together', async () => {
    route([
      [/^DELETE FROM device_tokens/, () => ({ affectedRows: 2 })],
      [/^DELETE FROM sip_push_bindings/, () => ({ affectedRows: 3 })],
    ]);
    expect(await platform.pruneStaleDeviceTokens(90)).toBe(5);
  });
});

describe('updateContact', () => {
  it('tells "no such id" from "nothing changed" and a duplicate number', async () => {
    route([
      [/^UPDATE contacts/, () => ({ affectedRows: 0 })],
      [/SELECT 1 AS found FROM contacts/, () => ({ found: 1 })],
    ]);
    expect(await platform.updateContact(1, 'A', '1', '1')).toBe(true);
    route([
      [/^UPDATE contacts/, () => ({ affectedRows: 0 })],
      [/SELECT 1 AS found FROM contacts/, () => null],
    ]);
    expect(await platform.updateContact(1, 'A', '1', '1')).toBe(false);
    route([[/^UPDATE contacts/, () => { throw dbError(1062); }]]);
    expect(await platform.updateContact(1, 'A', '1', '1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ops
// ---------------------------------------------------------------------------

describe('syncAgentsFromExtensions', () => {
  beforeEach(() => route([[/./, () => ({ affectedRows: 1 })]]));

  it('never prunes unless asked', async () => {
    await ops.syncAgentsFromExtensions(['1001', ' 1002 '], { '1001': 'Alice' });
    expect(executed().filter((s) => /DELETE/.test(s))).toEqual([]);
    expect(ex.mock.calls.map((c) => c[1])).toEqual([['1001', 'Alice'], ['1002', '1002']]);
  });

  it('prunes what is not in the list when prune is set (positional true = Python prune=True)', async () => {
    await ops.syncAgentsFromExtensions(['1001'], {}, true);
    expect(executed()).toContain('DELETE FROM agents WHERE extension NOT IN (?)');
  });

  it('an empty list does nothing unless pruneAllWhenEmpty', async () => {
    await ops.syncAgentsFromExtensions([], {}, { prune: true });
    expect(ex).not.toHaveBeenCalled();
    await ops.syncAgentsFromExtensions([], {}, { prune: true, pruneAllWhenEmpty: true });
    // The extensions go, and their current group membership ends with them (history stays).
    expect(executed()).toEqual(['UPDATE agent_group_history SET effective_to = NOW() WHERE effective_to IS NULL', 'DELETE FROM agents']);
  });
});

describe('syncQueuesFromList', () => {
  it("skips 'default' and never prunes it", async () => {
    route([[/./, () => ({ affectedRows: 1 })]]);
    await ops.syncQueuesFromList(['600', 'Default'], null, { prune: true });
    expect(ex.mock.calls[0][1]).toEqual(['600', '600']);
    expect(executed()[1]).toBe("DELETE FROM queues WHERE extension NOT IN (?) AND LOWER(extension) <> 'default'");
  });
});

describe('pause reasons', () => {
  const reason = (over: Record<string, unknown>) => ({ id: 1, code: 'lunch', label: 'Lunch', is_active: 1, is_system: 0, ...over });

  it('pauseReasonForNotReady accepts only active, non-system, existing codes', async () => {
    route([[/FROM pause_reasons WHERE code = \?/, (p) => ({
      lunch: reason({}),
      old: reason({ code: 'old', is_active: 0 }),
      __WRAPUP: reason({ code: '__WRAPUP', is_system: 1 }),
    } as Record<string, unknown>)[String(p[0])] ?? null]]);
    expect(await ops.pauseReasonForNotReady('lunch')).toMatchObject({ code: 'lunch' });
    expect(await ops.isValidNotReadyReason(' lunch ')).toBe(true);
    expect(await ops.isValidNotReadyReason('old')).toBe(false);
    expect(await ops.isValidNotReadyReason('__WRAPUP')).toBe(false);
    expect(await ops.isValidNotReadyReason('nope')).toBe(false);
    expect(await ops.isValidNotReadyReason('')).toBe(false);
  });

  it('pauseReasonList honours activeOnly / includeSystem', async () => {
    route([[/FROM pause_reasons/, () => []]]);
    await ops.pauseReasonList();
    await ops.pauseReasonList({ activeOnly: true, includeSystem: false });
    expect(q.mock.calls[0][0]).not.toMatch(/WHERE/);
    expect(q.mock.calls[1][0]).toMatch(/WHERE is_active = 1 AND is_system = 0 ORDER BY sort_order, label/);
  });

  it('pauseReasonUpdate refuses system rows, missing rows and empty updates', async () => {
    expect(await ops.pauseReasonUpdate(1, { code: 'x', is_system: 0 })).toBe(false);
    route([[/SELECT is_system FROM pause_reasons/, () => ({ is_system: 1 })]]);
    expect(await ops.pauseReasonUpdate(1, { label: 'X' })).toBe(false);
    route([[/SELECT is_system FROM pause_reasons/, () => null]]);
    expect(await ops.pauseReasonUpdate(1, { label: 'X' })).toBe(false);
    route([
      [/SELECT is_system FROM pause_reasons/, () => ({ is_system: 0 })],
      [/^UPDATE pause_reasons/, () => ({ affectedRows: 0 })],
    ]);
    expect(await ops.pauseReasonUpdate(1, { label: 'X', productive: 'yes', sort_order: '' })).toBe(true);
    const upd = ex.mock.calls.find((c) => /^UPDATE pause_reasons/.test(c[0]));
    expect(upd[0]).toBe('UPDATE pause_reasons SET label = ?, productive = ?, sort_order = ? WHERE id = ? AND is_system = 0');
    expect(upd[1]).toEqual(['X', 1, 100, 1]);
  });

  it('sort_order 0 is kept as 0 on create and update; blank means the default 100', async () => {
    route([[/^INSERT INTO pause_reasons/, () => ({ insertId: 9, affectedRows: 1 })]]);
    expect(await ops.pauseReasonCreate({ code: 'first', label: 'First', sort_order: 0 })).toBe(9);
    expect(ex.mock.calls[0][1][4]).toBe(0);
    expect(await ops.pauseReasonCreate({ code: 'blank', label: 'Blank', sort_order: '' })).toBe(9);
    expect(ex.mock.calls[1][1][4]).toBe(100);
    expect(await ops.pauseReasonCreate({ code: 'bad', label: 'Bad', sort_order: 'x' })).toBeNull();
    route([
      [/SELECT is_system FROM pause_reasons/, () => ({ is_system: 0 })],
      [/^UPDATE pause_reasons/, () => ({ affectedRows: 1 })],
    ]);
    expect(await ops.pauseReasonUpdate(1, { sort_order: 0 })).toBe(true);
    expect(ex.mock.calls.find((c) => /^UPDATE pause_reasons/.test(c[0]))?.[1]).toEqual([0, 1]);
  });

  it('pauseReasonCreate takes Python positional args or a fields object, always non-system', async () => {
    route([[/^INSERT INTO pause_reasons/, () => ({ insertId: 8, affectedRows: 1 })]]);
    expect(await ops.pauseReasonCreate(' coffee ', 'Coffee', true, '#fff', '15', false)).toBe(8);
    expect(ex.mock.calls[0][1]).toEqual(['coffee', 'Coffee', 1, '#fff', 15, 0, 1800]);
    expect(await ops.pauseReasonCreate({ code: 'tea', label: 'Tea' })).toBe(8);
    expect(ex.mock.calls[1][1]).toEqual(['tea', 'Tea', 0, null, 100, 1, 1800]); // no window given: 30 min
    expect(ex.mock.calls[1][0]).toMatch(/VALUES \(\?, \?, \?, \?, \?, \?, 0, \?\)$/);
    // The break window: seconds, blank/0 = none, out of range refused.
    expect(await ops.pauseReasonCreate({ code: 'lunch2', label: 'Lunch', max_break_secs: '3600' })).toBe(8);
    expect(ex.mock.calls[2][1][6]).toBe(3600);
    expect(await ops.pauseReasonCreate({ code: 'x', label: 'X', max_break_secs: 0 })).toBe(8);
    expect(ex.mock.calls[3][1][6]).toBeNull();
    expect(await ops.pauseReasonCreate({ code: 'n', label: 'N', max_break_secs: null })).toBe(8);
    expect(ex.mock.calls[4][1][6]).toBeNull(); // an explicit null is "no window", not the default
    expect(await ops.pauseReasonCreate({ code: 'y', label: 'Y', max_break_secs: 90000 })).toBeNull();
    expect(await ops.pauseReasonCreate({ code: 'z', label: 'Z', max_break_secs: 'abc' })).toBeNull();
    expect(await ops.pauseReasonCreate('', 'x')).toBeNull();
  });
});

describe('agentActivityTransition', () => {
  it('closes the open segment and opens the next one in one transaction', async () => {
    route([
      [/^UPDATE agent_activity/, () => ({ affectedRows: 1 })],
      [/^INSERT INTO agent_activity/, () => ({ insertId: 77, affectedRows: 1 })],
    ]);
    expect(await ops.agentActivityTransition(' 1001 ', 'not_ready', { reasonCode: 'lunch' })).toBe(77);
    expect(withTx).toHaveBeenCalledTimes(1);
    expect(ex.mock.calls[1][1]).toEqual(['1001', 'not_ready', 'lunch', null, null, 'ui']);
  });

  it('logout (null state) only closes', async () => {
    route([[/^UPDATE agent_activity/, () => ({ affectedRows: 1 })]]);
    expect(await ops.agentActivityTransition('1001', null)).toBeNull();
    expect(ex).toHaveBeenCalledTimes(1);
  });
});

describe('side segment tables (queue_login / extension_dnd / extension_registration)', () => {
  it('two concurrent opens for one extension insert ONE row (the login + its QueueMemberAdded race)', async () => {
    const open: string[] = [];
    route([
      // The read yields before answering, as a real round-trip does: without serialisation
      // both openers see "none open" and both insert.
      [/^SELECT id FROM queue_login/, async (p) => {
        // Answer from what was committed when the read was sent (a consistent read).
        const seen = open.filter((e) => e === p[0]).map(() => ({ id: 1 }));
        await new Promise((r) => setTimeout(r, 5));
        return seen;
      }],
      [/^INSERT INTO queue_login/, (p) => { open.push(String(p[0])); return { insertId: open.length, affectedRows: 1 }; }],
    ]);
    const results = await Promise.all([ops.queueLoginOpen('100', 'ui'), ops.queueLoginOpen('100', 'ami')]);
    expect(open).toEqual(['100']);
    expect(results.sort()).toEqual([false, true]);
  });

  it('registration rows carry how the phone is reachable', async () => {
    route([
      [/^SELECT id FROM extension_registration/, () => []],
      [/^INSERT INTO extension_registration/, () => ({ insertId: 1, affectedRows: 1 })],
    ]);
    expect(await ops.registrationOpen(' 100 ', 'push', 'ami')).toBe(true);
    const ins = ex.mock.calls.find((c) => /^INSERT INTO extension_registration/.test(String(c[0])))!;
    expect(String(ins[0])).toContain('(ext, source, via)');
    expect(ins[1]).toEqual(['100', 'ami', 'push']);
  });

  it('close stamps the end and duration of the open row only', async () => {
    route([[/^UPDATE extension_dnd SET ended_at = NOW\(\)/, () => ({ affectedRows: 1 })]]);
    expect(await ops.dndClose('100')).toBe(true);
    expect(String(ex.mock.calls[0][0])).toContain('WHERE ext = ? AND ended_at IS NULL');
  });
});

describe('supervision', () => {
  it('getSupervisionForTarget reads one monitored call oldest first', async () => {
    route([[/FROM call_supervision\s+WHERE target_linkedid = \?/, (p) => {
      expect(p).toEqual(['1700000000.1']);
      return [{ spy_linkedid: 's1', mode: 'listen' }];
    }]]);
    expect(await ops.getSupervisionForTarget('1700000000.1')).toEqual([{ spy_linkedid: 's1', mode: 'listen' }]);
    expect(await ops.getSupervisionForTarget('')).toEqual([]);
  });

  it('getSupervisionBySpyKeys keys rows by both spy ids', async () => {
    route([[/FROM call_supervision/, () => [{ spy_linkedid: 'L', spy_uniqueid: 'U', mode: 'barge' }]]]);
    const out = await ops.getSupervisionBySpyKeys(['L', null, 'U']);
    expect(Object.keys(out).sort()).toEqual(['L', 'U']);
  });

  it('recordSupervision coerces an unknown mode to listen', async () => {
    route([[/^INSERT INTO call_supervision/, () => ({ affectedRows: 1 })]]);
    expect(await ops.recordSupervision('S1', { mode: 'spy', targetLinkedid: 'T1' })).toBe(true);
    expect(ex.mock.calls[0][1]).toEqual(['S1', null, 'T1', null, null, 'listen', null]);
  });
});
