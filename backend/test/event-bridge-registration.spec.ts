/**
 * Extension card status vs. registration: the hint ORs the phone with Custom:DND<ext>, so
 * after DND has been toggled once an unregistered phone reads Idle there. The card must
 * follow the phone's real registration (found in a live test on FreePBX).
 */
jest.mock('../src/db/db-manager', () => ({ getSetting: jest.fn(async (_k: string, d: unknown) => d) }));
jest.mock('../src/services/vad-runner', () => ({ schedule: jest.fn() }));

import { AMIEventBridge } from '../src/core/event-bridge';
import { runtime } from '../src/core/runtime';
import { AMIExtensionsMonitor } from '../src/services/ami';
import type { RegistrationTracker } from '../src/services/registration';

function stateFor(hint: string, registered: boolean | null): unknown {
  const monitor = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 1 });
  monitor.monitored = new Set(['100']);
  monitor.extensions.set('100', { Exten: '100', Status: hint });
  runtime.registration = registered === null ? null : ({ registered: () => registered } as unknown as RegistrationTracker);
  const bridge = new AMIEventBridge(monitor);
  const s = bridge.buildState(null, null) as { extensions: Record<string, { status: string }> };
  return s.extensions['100'].status;
}

afterEach(() => {
  runtime.registration = null;
});

describe('extension card status', () => {
  it('an Idle hint with the phone unregistered (Custom:DND NOT_INUSE) is Offline', () => {
    expect(stateFor('0', false)).toBe('unavailable');
  });
  it('a Busy hint with the phone unregistered (DND on) is Offline', () => {
    expect(stateFor('2', false)).toBe('unavailable');
  });
  it('a registered phone keeps the hint', () => {
    expect(stateFor('0', true)).toBe('idle');
    expect(stateFor('1', true)).toBe('in_call');
  });
  it('without the tracker (tests, older wiring) the hint is used as before', () => {
    expect(stateFor('0', null)).toBe('idle');
  });
  it('a Busy hint with no live call is not a call (Custom:DND BUSY left by *78 or a DND toggle)', () => {
    expect(stateFor('2', true)).toBe('idle');
    expect(stateFor('2', null)).toBe('idle');
  });
  it('a Busy hint with a live call is the call', () => {
    const monitor = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 1 });
    monitor.monitored = new Set(['100']);
    monitor.extensions.set('100', { Exten: '100', Status: '2' });
    monitor.activeCalls.set('100', { channel: 'PJSIP/100-00000001', state: 'Up', start_time: new Date() });
    const s = new AMIEventBridge(monitor).buildState(null, null) as { extensions: Record<string, { status: string }> };
    expect(s.extensions['100'].status).toBe('in_call');
  });
});

describe('DND toggled from OpDesk keeps the hint in step', () => {
  function monitorWith(devices: string | null) {
    const monitor = new AMIExtensionsMonitor({ host: '127.0.0.1', port: 1 });
    const sent: Array<[string, Record<string, string>]> = [];
    jest.spyOn(monitor, 'sendAsync').mockImplementation(async (action: string, params?: Record<string, unknown> | null) => {
      sent.push([action, (params ?? {}) as Record<string, string>]);
      if (action === 'Command') return devices === null ? 'Response: Error\r\n' : `Response: Success\r\nOutput: Value: ${devices}\r\n`;
      return 'Response: Success\r\n';
    });
    const states = () => sent.filter(([a]) => a === 'Setvar').map(([, p]) => `${p.Variable}=${p.Value}`);
    return { monitor, states };
  }

  it('DND off sets Custom:DND and every device DEVDND back to NOT_INUSE', async () => {
    const { monitor, states } = monitorWith('100&100b');
    expect(await monitor.setDnd('100', false)).toBe(true);
    expect(states()).toEqual([
      'DEVICE_STATE(Custom:DND100)=NOT_INUSE',
      'DEVICE_STATE(Custom:DEVDND100)=NOT_INUSE',
      'DEVICE_STATE(Custom:DEVDND100b)=NOT_INUSE',
    ]);
  });

  it('DND on sets them BUSY, falling back to the extension as its device', async () => {
    const { monitor, states } = monitorWith(null);
    expect(await monitor.setDnd('100', true)).toBe(true);
    expect(monitor.dnd.has('100')).toBe(true);
    expect(states()).toEqual(['DEVICE_STATE(Custom:DND100)=BUSY', 'DEVICE_STATE(Custom:DEVDND100)=BUSY']);
  });
});
