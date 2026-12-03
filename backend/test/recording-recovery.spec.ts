/**
 * The recording recovery sweep: which leftover legs count as a call that missed its
 * post-call run (old enough, not header-only, no VAD row). The run itself is vad-runner's
 * own path and is covered elsewhere; here every candidate is ruled out on purpose.
 */

import { promises as fsp } from 'fs';
import * as os from 'os';
import * as path from 'path';

let mockTmp = '';

jest.mock('../src/db/db-manager', () => ({
  getSetting: jest.fn(async (_key: string, fallback: string | null = null) => fallback),
  getCallVadFromDb: jest.fn(async () => null),
}));
jest.mock('../src/services/dialplan', () => ({
  get RECORD_SINGLE_DIR() {
    return require('path').join(mockTmp, 'single');
  },
  get RECORD_MIX_DIR() {
    return require('path').join(mockTmp, 'monitor');
  },
}));

import * as dbm from '../src/db/db-manager';
import { recoverMissedRecordings, SWEEP_MIN_AGE_S } from '../src/services/vad-runner';

const vadRow = dbm.getCallVadFromDb as jest.Mock;

async function leg(dayDir: string, base: string, bytes: number, ageSecs: number): Promise<void> {
  const file = path.join(dayDir, `${base}-sp1.wav`);
  await fsp.writeFile(file, Buffer.alloc(bytes));
  const t = new Date(Date.now() - ageSecs * 1000);
  await fsp.utimes(file, t, t);
}

describe('recoverMissedRecordings', () => {
  let dayDir = '';
  beforeEach(async () => {
    mockTmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'rec-recovery-'));
    const d = new Date();
    dayDir = path.join(mockTmp, 'single', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    await fsp.mkdir(dayDir, { recursive: true });
    vadRow.mockReset();
  });
  afterEach(async () => {
    await fsp.rm(mockTmp, { recursive: true, force: true });
  });

  it('leaves alone legs that are too new, header-only, or already analysed', async () => {
    await leg(dayDir, '20261203-100-200-1795000000.11', 8000, 10); // still being written
    await leg(dayDir, '20261203-100-200-1795000000.12', 44, SWEEP_MIN_AGE_S + 60); // nobody answered
    await leg(dayDir, '20261203-100-200-1795000000.13', 8000, SWEEP_MIN_AGE_S + 60); // has a VAD row
    vadRow.mockImplementation(async (uid: string) => (uid === '1795000000.13' ? { uniqueid: uid } : null));
    expect(await recoverMissedRecordings()).toBe(0);
    expect(vadRow.mock.calls.map((c) => c[0])).toEqual(['1795000000.13']);
  });

  it('a missing day folder is not an error', async () => {
    await fsp.rm(path.join(mockTmp, 'single'), { recursive: true, force: true });
    expect(await recoverMissedRecordings()).toBe(0);
  });
});
