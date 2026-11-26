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
});
