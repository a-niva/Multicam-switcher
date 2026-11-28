import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { concordanceFor, decimate, type ConcordanceClip } from './concordance';

const SR = 8000;
const fps = { num: 25, den: 1 };
const SPF = SR / 25;

describe('concordanceFor', () => {
  // A: 60 s from scene second 0. B: 20 s from scene second 10 (frame 250). C: same camera as A.
  const pcm: Record<string, Int16Array> = {
    A: synthPcm({ lengthSamples: 60 * SR, seed: 4 }),
    B: synthPcm({ lengthSamples: 20 * SR, offsetSamples: 250 * SPF, seed: 4, gain: 0.5, noise: 0.05, lowpass: 2000 }),
    C: synthPcm({ lengthSamples: 20 * SR, offsetSamples: 1000 * SPF, seed: 4 })
  };
  const dec = Object.fromEntries(Object.entries(pcm).map(([k, v]) => [k, decimate(v, SR)]));
  const signal = (id: string) => dec[id] ?? null;
  const A: ConcordanceClip = { id: 'A', angle: 1, offsetFrames: 0, durationFrames: 1500 };
  const B: ConcordanceClip = { id: 'B', angle: 2, offsetFrames: 250, durationFrames: 500 };

  it('green where another camera films at the right place, null where none does', () => {
    const a = concordanceFor(A, [A, B], signal, fps);
    expect(a).toHaveLength(30); // 2 s windows
    a.forEach((v, w) => {
      if (w >= 5 && w < 15) expect(v, `window ${w}`).toBeGreaterThan(0.8); // B covers 10-30 s
      else if (w < 4 || w > 15) expect(v, `window ${w}`).toBeNull();
    });
    const b = concordanceFor(B, [A, B], signal, fps);
    expect(b).toHaveLength(10);
    expect(b.every((v) => v !== null && v > 0.8)).toBe(true);
  });

  it('red when the clip is placed a few frames off', () => {
    const off = { ...B, offsetFrames: 254 };
    const b = concordanceFor(off, [A, off], signal, fps);
    expect(b.every((v) => v !== null && v < 0.3)).toBe(true);
  });

  it('a clip of the same camera does not count; no sound gives null', () => {
    const C: ConcordanceClip = { id: 'C', angle: 1, offsetFrames: 1000, durationFrames: 500 };
    expect(concordanceFor(C, [A, C], signal, fps).every((v) => v === null)).toBe(true);
    expect(concordanceFor(B, [A, B], (id) => (id === 'A' ? null : signal(id)), fps).every((v) => v === null)).toBe(true);
    const silent = new Float32Array(20 * 2000);
    expect(concordanceFor(B, [A, B], (id) => (id === 'B' ? silent : signal(id)), fps).every((v) => v === null)).toBe(true);
  });
});
