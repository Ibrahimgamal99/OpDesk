import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { encodePcm16Wav, mixLegs, parsePcmWav, rebuildMixIfStretched } from '../src/services/recording-mix';

function tone(n: number, amp: number, period: number): Int16Array {
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(amp * Math.sin((2 * Math.PI * i) / period));
  return out;
}

describe('recording mix rebuild', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mix-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const write = (name: string, s: Int16Array) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, encodePcm16Wav(s, 8000));
    return p;
  };

  it('round-trips a 16-bit mono WAV', () => {
    const s = tone(800, 1000, 40);
    const w = parsePcmWav(encodePcm16Wav(s, 8000))!;
    expect(w).toMatchObject({ channels: 1, sampleRate: 8000, bitsPerSample: 16 });
    expect(w.data.length).toBe(1600);
  });

  it('sums the legs and clips to 16 bits', () => {
    const m = mixLegs(Int16Array.from([30000, -30000, 5]), Int16Array.from([10000, -10000]));
    expect(Array.from(m)).toEqual([32767, -32768, 5]);
  });

  it('rebuilds a mix stretched past its legs (the Opus case)', async () => {
    const a = tone(8000, 4000, 40);
    const b = tone(8000, 3000, 25);
    const sp1 = write('x-sp1.wav', a);
    const sp2 = write('x-sp2.wav', b);
    const mix = write('x.wav', tone(24000, 2000, 120));
    expect(await rebuildMixIfStretched(mix, sp1, sp2)).toBe('rebuilt');
    const w = parsePcmWav(fs.readFileSync(mix))!;
    expect(w.data.length / 2).toBe(8000);
    expect(w.data.readInt16LE(20)).toBe(a[10] + b[10]);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('leaves a mix of the right length alone', async () => {
    const sp1 = write('y-sp1.wav', tone(8000, 4000, 40));
    const sp2 = write('y-sp2.wav', tone(8000, 3000, 25));
    const mix = write('y.wav', tone(8100, 2000, 50));
    const before = fs.readFileSync(mix);
    expect(await rebuildMixIfStretched(mix, sp1, sp2)).toBe('ok');
    expect(fs.readFileSync(mix).equals(before)).toBe(true);
  });

  it('skips when a leg is missing or not PCM', async () => {
    const sp1 = write('z-sp1.wav', tone(8000, 4000, 40));
    const mix = write('z.wav', tone(24000, 2000, 120));
    expect(await rebuildMixIfStretched(mix, sp1, null)).toBe('skipped');
    const junk = path.join(dir, 'z-sp2.wav');
    fs.writeFileSync(junk, Buffer.from('not a wav'));
    expect(await rebuildMixIfStretched(mix, sp1, junk)).toBe('skipped');
  });
});
