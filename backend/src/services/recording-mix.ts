/**
 * Rebuild a call's mixed recording from its two single legs when MixMonitor wrote it wrong.
 *
 * With Opus on a channel, Asterisk's MixMonitor writes the MIXED file at the wrong rate:
 * the whole call lands stretched (3x for Opus) in an 8 kHz WAV, so it plays slowly and runs
 * far past the call's length. The r()/t() single legs written by the same MixMonitor are
 * correct and start together (the `b` flag starts all three at the bridge), so summing them
 * sample by sample gives the mix the file should have held.
 *
 * Only 16-bit PCM WAV legs with a matching format are handled. A mix whose length already
 * matches its legs is left alone, as is anything this cannot read: a recording is never
 * replaced with something worse than what Asterisk wrote.
 */

import { promises as fsp } from 'fs';
import * as path from 'path';
import { getLogger } from '../core/logger';

const log = getLogger('services.recording_mix');

/** How far the mix may differ from its longer leg before it counts as stretched. */
export const LENGTH_TOLERANCE = 0.05;

export interface PcmWav {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  /** The data chunk's bytes. */
  data: Buffer;
}

/** The fmt and data chunks of a PCM WAV, or null when it is not one this can read. */
export function parsePcmWav(buf: Buffer): PcmWav | null {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let fmt: Omit<PcmWav, 'data'> | null = null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      const audioFormat = buf.readUInt16LE(body);
      if (audioFormat !== 1) return null; // PCM only
      fmt = {
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!fmt) return null;
      // A file Asterisk did not finalise can carry a size past the end: take what is there.
      return { ...fmt, data: buf.subarray(body, Math.min(body + size, buf.length)) };
    }
    off = body + size + (size & 1);
  }
  return null;
}

/** A 16-bit mono PCM WAV of `samples`. */
export function encodePcm16Wav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  Buffer.from(samples.buffer, samples.byteOffset, dataBytes).copy(out, 44);
  return out;
}

function isMono16(w: PcmWav | null): w is PcmWav {
  return w !== null && w.channels === 1 && w.bitsPerSample === 16;
}

function samplesOf(w: PcmWav): Int16Array {
  const n = Math.floor(w.data.length / 2);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = w.data.readInt16LE(i * 2);
  return out;
}

/** The two legs summed (clipped to 16 bits), as long as the longer one. */
export function mixLegs(a: Int16Array, b: Int16Array): Int16Array {
  const out = new Int16Array(Math.max(a.length, b.length));
  for (let i = 0; i < out.length; i++) {
    const s = (a[i] ?? 0) + (b[i] ?? 0);
    out[i] = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
  }
  return out;
}

export type RebuildOutcome = 'rebuilt' | 'ok' | 'skipped';

/**
 * Replace `mixPath` with sp1 + sp2 when its length is off from the legs' by more than
 * LENGTH_TOLERANCE. 'ok' = the mix was already right; 'skipped' = could not judge or build
 * (missing leg, unreadable or non-PCM file, mismatched formats). The file is swapped in by
 * rename, keeping the original's owner and mode.
 */
export async function rebuildMixIfStretched(mixPath: string, sp1: string | null, sp2: string | null): Promise<RebuildOutcome> {
  if (!sp1 || !sp2) return 'skipped';
  let mix: PcmWav | null;
  let a: PcmWav | null;
  let b: PcmWav | null;
  let st: import('fs').Stats;
  try {
    [mix, a, b] = (await Promise.all([mixPath, sp1, sp2].map((p) => fsp.readFile(p)))).map(parsePcmWav);
    st = await fsp.stat(mixPath);
  } catch (e) {
    log.warning('Recording mix check could not read %s: %s', mixPath, e);
    return 'skipped';
  }
  if (!isMono16(mix) || !isMono16(a) || !isMono16(b)) return 'skipped';
  if (a.sampleRate !== b.sampleRate || mix.sampleRate !== a.sampleRate) return 'skipped';

  const legSamples = Math.max(a.data.length, b.data.length) / 2;
  const mixSamples = mix.data.length / 2;
  if (legSamples === 0) return 'skipped';
  if (Math.abs(mixSamples - legSamples) <= legSamples * LENGTH_TOLERANCE) return 'ok';

  const out = encodePcm16Wav(mixLegs(samplesOf(a), samplesOf(b)), a.sampleRate);
  const tmp = path.join(path.dirname(mixPath), `.${path.basename(mixPath)}.${process.pid}.tmp`);
  try {
    await fsp.writeFile(tmp, out, { mode: st.mode & 0o777 });
    await fsp.chown(tmp, st.uid, st.gid).catch(() => undefined); // only root can; Asterisk's file stays Asterisk's
    await fsp.rename(tmp, mixPath);
  } catch (e) {
    await fsp.unlink(tmp).catch(() => undefined);
    log.warning('Recording mix rebuild failed for %s: %s', mixPath, e);
    return 'skipped';
  }
  log.info(
    'Recording mix rebuilt from its legs: %s (was %ss, legs %ss)',
    mixPath,
    (mixSamples / mix.sampleRate).toFixed(1),
    (legSamples / a.sampleRate).toFixed(1),
  );
  return 'rebuilt';
}
