/** ConnectionManager.refreshScopes: stored scopes, and sockets of users who lost their account. */
import { WebSocket } from 'ws';
import { ConnectionManager } from '../src/core/ws-manager';

const fakeSocket = () => ({ readyState: WebSocket.OPEN, close: jest.fn(), send: jest.fn() }) as unknown as WebSocket & { close: jest.Mock };

const SUP = { user_id: 2, role: 'supervisor', extension: '200', monitor_modes: ['listen', 'barge'], live_agent_extensions: ['101'], live_queue_names: ['800'] };

test('a deleted or deactivated user loses the socket (4001); unreadable keeps the old scope', async () => {
  const m = new ConnectionManager();
  const gone = fakeSocket();
  const blip = fakeSocket();
  await m.connect(gone, { ...SUP });
  await m.connect(blip, { ...SUP, user_id: 3 });
  const changed = await m.refreshScopes(async (uid) => (uid === 2 ? { revoked: true } : null));
  expect(changed).toEqual([]);
  expect(gone.close).toHaveBeenCalledWith(4001);
  expect(m.activeConnections.has(gone)).toBe(false);
  expect(blip.close).not.toHaveBeenCalled();
  expect(m.getScope(blip)).toMatchObject({ user_id: 3, live_agent_extensions: ['101'] });
});

test('a change that hides nothing is still stored (supervision modes), but pushes no state', async () => {
  const m = new ConnectionManager();
  const ws = fakeSocket();
  await m.connect(ws, { ...SUP });
  const changed = await m.refreshScopes(async () => ({ ...SUP, monitor_modes: ['listen'] }));
  expect(changed).toEqual([]);
  expect(m.getScope(ws).monitor_modes).toEqual(['listen']);
  const moved = await m.refreshScopes(async () => ({ ...SUP, live_agent_extensions: ['101', '102'] }));
  expect(moved.map(([s]) => s)).toEqual([ws]);
});
