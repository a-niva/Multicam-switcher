import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { SYNC_SAMPLE_RATE } from '../ipc';
import { correlate, lagToFrames, normalizeOffsets, SYNC_CONFIDENCE_THRESHOLD } from './correlate';

const fps25 = { num: 25, den: 1 };
const fps23 = { num: 24000, den: 1001 };
const ref = synthPcm({ lengthSamples: 160000 });

describe('correlate', () => {
  it.each([0, 296, 11840, -35840, 80000, -1])('finds the exact lag %i', (lag) => {
    const other = synthPcm({ lengthSamples: 160000, offsetSamples: lag });
    const r = correlate(ref, other);
    expect(r.lagSamples).toBe(lag);
    expect(r.confidence).toBeGreaterThan(SYNC_CONFIDENCE_THRESHOLD);
  });

  it('handles different lengths and gains', () => {
    const short = synthPcm({ lengthSamples: 60000, offsetSamples: 50000, gain: 0.2 });
    expect(correlate(ref, short).lagSamples).toBe(50000);
    // ref shorter than other, other started earlier
    const long = synthPcm({ lengthSamples: 200000, offsetSamples: -20000, gain: 1.8 });
    expect(correlate(short, long).lagSamples).toBe(-70000);
  });

  it('positive lag means other started later: other.offset = ref.offset + lag', () => {
    // 37 frames at 25 fps later.
    const other = synthPcm({ offsetSamples: (37 * SYNC_SAMPLE_RATE) / 25 });
    const r = correlate(ref, other);
    expect(lagToFrames(r.lagSamples, SYNC_SAMPLE_RATE, fps25)).toBe(37);
  });

  it('stays within ±1 frame on a degraded copy (noise, low-pass, gain)', () => {
    const lag = -112 * 320; // -112 frames at 25 fps
    const other = synthPcm({ offsetSamples: lag, noise: 0.1, lowpass: 800, gain: 0.3 });
    const r = correlate(ref, other);
    expect(Math.abs(lagToFrames(r.lagSamples, SYNC_SAMPLE_RATE, fps25) + 112)).toBeLessThanOrEqual(1);
    expect(r.confidence).toBeGreaterThan(SYNC_CONFIDENCE_THRESHOLD);

    const lag23 = Math.round((250 * 1001 * SYNC_SAMPLE_RATE) / 24000); // 250 frames at 23.976
    const other23 = synthPcm({ offsetSamples: lag23, noise: 0.15, lowpass: 1200, gain: 2 });
    const r23 = correlate(ref, other23);
    expect(Math.abs(lagToFrames(r23.lagSamples, SYNC_SAMPLE_RATE, fps23) - 250)).toBeLessThanOrEqual(1);
  });

  it('reports a low confidence on unrelated audio', () => {
    const unrelated = synthPcm({ seed: 42 });
    expect(correlate(ref, unrelated).confidence).toBeLessThan(SYNC_CONFIDENCE_THRESHOLD);
  });

  it('respects maxLagSamples', () => {
    const other = synthPcm({ offsetSamples: 30000 });
    const r = correlate(ref, other, { maxLagSamples: 10000 });
    expect(Math.abs(r.lagSamples)).toBeLessThanOrEqual(10000);
    expect(correlate(ref, other, { maxLagSamples: 31000 }).lagSamples).toBe(30000);
  });

  it('handles 4 angles of 3 minutes (zero-padded to 2^22)', () => {
    const len = 3 * 60 * 8000;
    const big = synthPcm({ lengthSamples: len });
    for (const lag of [12345, -400000, 700000]) {
      const o = synthPcm({ lengthSamples: len - 999, offsetSamples: lag, noise: 0.05 });
      expect(correlate(big, o).lagSamples).toBe(lag);
    }
  }, 20000);

  it('rejects empty audio', () => {
    expect(() => correlate(new Int16Array(0), ref)).toThrow();
  });
});

describe('lagToFrames / normalizeOffsets', () => {
  it('rounds to the nearest frame', () => {
    expect(lagToFrames(320, 8000, fps25)).toBe(1);
    expect(lagToFrames(159, 8000, fps25)).toBe(0);
    expect(lagToFrames(-161, 8000, fps25)).toBe(-1);
  });

  it('moves the earliest clip to 0', () => {
    expect(normalizeOffsets([0, 37, -112, 250])).toEqual({ offsets: [112, 149, 0, 362], shift: 112 });
    expect(normalizeOffsets([])).toEqual({ offsets: [], shift: 0 });
  });
});
