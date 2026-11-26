import { describe, expect, it } from 'vitest';
import { synthPcm } from './synthPcm';

describe('synthPcm', () => {
  it('is deterministic', () => {
    expect(synthPcm({ lengthSamples: 1000 })).toEqual(synthPcm({ lengthSamples: 1000 }));
  });

  it('other[i] === ref[i + offset] without degradation', () => {
    const ref = synthPcm({ lengthSamples: 4000 });
    const other = synthPcm({ lengthSamples: 4000, offsetSamples: 296 });
    for (let i = 0; i < 3000; i++) expect(other[i]).toBe(ref[i + 296]);
    const early = synthPcm({ lengthSamples: 4000, offsetSamples: -500 });
    for (let i = 500; i < 4000; i++) expect(early[i]).toBe(ref[i - 500]);
  });

  it('degradations change the signal', () => {
    const ref = synthPcm({ lengthSamples: 2000 });
    const deg = synthPcm({ lengthSamples: 2000, noise: 0.05, gain: 0.5, lowpass: 1000 });
    expect(deg).not.toEqual(ref);
  });

  it('has no self-similarity at any lag, whatever the seed (PRNG quality)', () => {
    const corr = (x: Int16Array, y: Int16Array, lag: number) => {
      let s = 0, a = 0, b = 0;
      for (let i = 0; i + lag < x.length; i++) {
        s += x[i] * y[i + lag];
        a += x[i] * x[i];
        b += y[i + lag] * y[i + lag];
      }
      return s / Math.sqrt(a * b);
    };
    for (const seed of [1, 2, 7, 42]) {
      const x = synthPcm({ seed });
      for (const lag of [800, 1600, 3200, 6400, 12800]) expect(Math.abs(corr(x, x, lag))).toBeLessThan(0.05);
    }
    expect(Math.abs(corr(synthPcm({ seed: 1 }), synthPcm({ seed: 2 }), 0))).toBeLessThan(0.05);
  });
});
