import { describe, expect, it } from 'vitest';
import { crossCorrelate, lagToFrames, normalizeOffsets, prefixEnergy } from './correlate';

const fps25 = { num: 25, den: 1 };

describe('crossCorrelate', () => {
  it('matches the direct sum for every lag, both signs, different lengths', () => {
    const ref = Array.from({ length: 37 }, (_, i) => Math.sin(i * 1.3) + (i % 5));
    const other = Array.from({ length: 23 }, (_, i) => Math.cos(i * 0.7) - (i % 3));
    const out = crossCorrelate(ref, other, -30, 40);
    for (let k = -30; k <= 40; k++) {
      let s = 0;
      for (let i = 0; i < other.length; i++) if (i + k >= 0 && i + k < ref.length) s += other[i] * ref[i + k];
      expect(out[k + 30]).toBeCloseTo(s, 9);
    }
  });

  it('peaks at the lag where other[i] = ref[i + lag]', () => {
    const ref = Array.from({ length: 200 }, (_, i) => Math.sin(i * i * 0.01));
    const other = ref.slice(57, 157);
    const out = crossCorrelate(ref, other, -100, 150);
    let best = 0;
    for (let j = 1; j < out.length; j++) if (out[j] > out[best]) best = j;
    expect(best - 100).toBe(57);
  });

  it('prefixEnergy sums squares', () => {
    expect([...prefixEnergy([1, -2, 3])]).toEqual([0, 1, 5, 14]);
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
