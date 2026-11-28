import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { AudioIndex, envelope, ENV_RATE, flipCoarse, coarseMatch } from './match';

const SR = 8000;
const MIN = 60 * SR;

describe('envelope', () => {
  it('is one value per 10 ms and ignores the gain', () => {
    const a = synthPcm({ lengthSamples: 10 * SR });
    const b = synthPcm({ lengthSamples: 10 * SR, gain: 0.25 });
    const ea = envelope(a, SR);
    const eb = envelope(b, SR);
    expect(ea.length).toBe(10 * ENV_RATE);
    let diff = 0;
    for (let i = 0; i < ea.length; i++) diff = Math.max(diff, Math.abs(ea[i] - eb[i]));
    expect(diff).toBeLessThan(0.05);
  });

  it('is centred (moving average removed)', () => {
    const e = envelope(synthPcm({ lengthSamples: 20 * SR }), SR);
    let s = 0;
    for (const v of e) s += v;
    expect(Math.abs(s / e.length)).toBeLessThan(0.05);
  });
});

describe('coarse then fine', () => {
  it('finds the exact lag on 20 minutes with different gains, noises and filters', () => {
    const idx = new AudioIndex(SR);
    idx.set('A', synthPcm({ lengthSamples: 20 * MIN, seed: 3 }));
    const lags = { B: 7 * MIN + 1234, C: -3 * MIN - 77, D: 12 * MIN + 5 };
    idx.set('B', synthPcm({ lengthSamples: 6 * MIN, offsetSamples: lags.B, seed: 3, gain: 0.3, noise: 0.08, lowpass: 900 }));
    idx.set('C', synthPcm({ lengthSamples: 10 * MIN, offsetSamples: lags.C, seed: 3, gain: 1.7, noise: 0.15, lowpass: 2500 }));
    idx.set('D', synthPcm({ lengthSamples: 8 * MIN, offsetSamples: lags.D, seed: 3, gain: 0.6, noise: 0.05 }));
    for (const [id, lag] of Object.entries(lags)) {
      const c = idx.candidates(id, 'A');
      expect(c[0].lag, id).toBe(lag);
      expect(c[0].evidence, id).toBeGreaterThan(0.9);
      // Same pair the other way round: negated lag, no new computation.
      const before = idx.work.fine;
      expect(idx.candidates('A', id)[0].lag).toBe(-lag);
      expect(idx.work.fine).toBe(before);
    }
  }, 60000);

  it('gives a low evidence for unrelated audio', () => {
    const idx = new AudioIndex(SR);
    idx.set('A', synthPcm({ lengthSamples: 2 * MIN, seed: 1 }));
    idx.set('B', synthPcm({ lengthSamples: MIN, seed: 42 }));
    const best = idx.candidates('B', 'A')[0];
    expect(best?.evidence ?? 0).toBeLessThan(0.2);
  });

  it('flips a coarse pass exactly', () => {
    const a = envelope(synthPcm({ lengthSamples: 30 * SR }), SR);
    const b = envelope(synthPcm({ lengthSamples: 20 * SR, offsetSamples: 5 * SR }), SR);
    const ab = coarseMatch(b, a, 80)!;
    const ba = coarseMatch(a, b, 80)!;
    expect(flipCoarse(ab).minLag).toBe(ba.minLag);
    expect(flipCoarse(ab).peaks[0].lag).toBe(ba.peaks[0].lag);
    expect(ab.peaks[0].lag).toBe(500);
  });
});
