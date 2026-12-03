/** Analytics layouts: item validation, the group merge, who may save what, and resolution. */
const mockRows = new Map<string, string>();
jest.mock('../src/db/pool', () => ({
  queryOne: jest.fn(async (_sql: string, [scope, id, page]: unknown[]) => {
    const items = mockRows.get(`${scope}/${id}/${page}`);
    return items === undefined ? null : { items };
  }),
  query: jest.fn(async () => []),
  execute: jest.fn(async () => ({ affectedRows: 1 })),
}));
jest.mock('../src/db/db-manager', () => ({
  getUserGroupIds: jest.fn(async (uid: number) => (uid === 7 ? [3, 4] : [])),
  getGroup: jest.fn(async (id: number) => (id === 3 || id === 4 ? { id, name: `G${id}` } : null)),
  getGroupsList: jest.fn(async () => [{ id: 3, name: 'G3' }, { id: 4, name: 'G4' }, { id: 5, name: 'G5' }]),
}));

import {
  assertMayEdit, builtinLayout, editableScopes, LayoutError, mergeGroupLayouts, normalizeItems, resolveLayout,
} from '../src/services/analytics-layout';

const L = (ids: Array<[string, boolean]>) => JSON.stringify(ids.map(([id, shown]) => ({ id, shown })));

beforeEach(() => mockRows.clear());

describe('normalizeItems', () => {
  it('keeps the order given and appends what the page gained', () => {
    const out = normalizeItems('queues', [{ id: 'detail', shown: false }, { id: 'compare', shown: true }]);
    expect(out).toEqual([{ id: 'detail', shown: false }, { id: 'compare', shown: true }, { id: 'queueCards', shown: true }]);
  });
  it('refuses unknown, repeated and malformed items with a 422', () => {
    expect(() => normalizeItems('queues', [{ id: 'nope', shown: true }])).toThrow(LayoutError);
    expect(() => normalizeItems('queues', [{ id: 'detail', shown: true }, { id: 'detail', shown: false }])).toThrow(LayoutError);
    expect(() => normalizeItems('queues', [{ id: 'detail' }])).toThrow(LayoutError);
    expect(() => normalizeItems('queues', 'x')).toThrow(LayoutError);
  });
});

describe('mergeGroupLayouts', () => {
  it('an item shows when any group shows it; the first group orders', () => {
    const a = normalizeItems('queues', [{ id: 'detail', shown: false }, { id: 'compare', shown: false }, { id: 'queueCards', shown: true }]);
    const b = normalizeItems('queues', [{ id: 'compare', shown: true }, { id: 'detail', shown: false }, { id: 'queueCards', shown: false }]);
    expect(mergeGroupLayouts('queues', [a, b])).toEqual([
      { id: 'detail', shown: false }, { id: 'compare', shown: true }, { id: 'queueCards', shown: true },
    ]);
  });
});

describe('resolveLayout', () => {
  it('own > groups > default > built-in', async () => {
    expect(await resolveLayout(7, 'queues')).toEqual({ items: builtinLayout('queues'), source: 'builtin' });
    mockRows.set('default/0/queues', L([['detail', false]]));
    expect((await resolveLayout(7, 'queues')).source).toBe('default');
    mockRows.set('group/4/queues', L([['compare', false]]));
    expect((await resolveLayout(7, 'queues')).source).toBe('group');
    mockRows.set('user/7/queues', L([['queueCards', false]]));
    const own = await resolveLayout(7, 'queues');
    expect(own.source).toBe('user');
    expect(own.items[0]).toEqual({ id: 'queueCards', shown: false });
  });
});

describe('who may save what', () => {
  const agent = { id: 9, role: 'agent' };
  const sup = { id: 7, role: 'supervisor' };
  const admin = { id: 1, role: 'admin' };
  const refused = (p: Promise<void>, status: number) => expect(p).rejects.toMatchObject({ status });

  it('everyone saves their own, nobody saves someone else\'s', async () => {
    await expect(assertMayEdit(agent, 'user', 9)).resolves.toBeUndefined();
    await refused(assertMayEdit(admin, 'user', 9), 403);
  });
  it('a supervisor sets the groups they run; an admin any group and the default', async () => {
    await expect(assertMayEdit(sup, 'group', 3)).resolves.toBeUndefined();
    await refused(assertMayEdit(sup, 'group', 5), 403);
    await refused(assertMayEdit(sup, 'default', 0), 403);
    await refused(assertMayEdit(agent, 'group', 3), 403);
    await expect(assertMayEdit(admin, 'group', 5 - 1)).resolves.toBeUndefined();
    await refused(assertMayEdit(admin, 'group', 99), 404);
    await expect(assertMayEdit(admin, 'default', 0)).resolves.toBeUndefined();
  });
  it('an API key edits nothing', async () => {
    await refused(assertMayEdit({ id: 1, role: 'admin', api_key: true }, 'default', 0), 403);
    expect(await editableScopes({ id: 1, role: 'admin', api_key: true })).toEqual([]);
  });
  it('lists the scopes each role may save for', async () => {
    expect((await editableScopes(agent)).map((s) => s.scope)).toEqual(['user']);
    expect((await editableScopes(sup)).map((s) => `${s.scope}:${s.scope_id}`)).toEqual(['user:7', 'group:3', 'group:4']);
    expect((await editableScopes(admin)).map((s) => `${s.scope}:${s.scope_id}`)).toEqual(['user:1', 'group:3', 'group:4', 'group:5', 'default:0']);
  });
});
