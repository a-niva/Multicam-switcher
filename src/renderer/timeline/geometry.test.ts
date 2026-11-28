import { describe, expect, it } from 'vitest';
import {
  MAX_PPF,
  clampScroll,
  concordanceAt,
  concordanceLevel,
  fitView,
  frameToX,
  hitCutEdge,
  peakRange,
  peakWindowAt,
  snapFrame,
  tickStep,
  xToEdge,
  xToFrame,
  zoomAt
} from './geometry';

const fps25 = { num: 25, den: 1 };
const ntsc = { num: 24000, den: 1001 };

describe('concordance band', () => {
  const v = [1, 0.9, null, null, null, 0.1, 0.5];
  it('one pixel per window, or the mean of several (zoomed out)', () => {
    expect(concordanceAt(v, 0, 1)).toBe(1);
    expect(concordanceAt(v, 2, 2)).toBeNull(); // at least one window
    expect(concordanceAt(v, 0, 2)).toBeCloseTo(0.95);
    expect(concordanceAt(v, 0, 7)).toBeCloseTo(0.625); // 4 known of 7: mean
    expect(concordanceAt(v, 1, 6)).toBeNull(); // mostly nobody else films
    expect(concordanceAt(v, 7, 9)).toBeUndefined();
  });
  it('colour levels', () => {
    expect([0.9, 0.45, 0.1, null].map(concordanceLevel)).toEqual(['ok', 'warn', 'bad', 'none']);
  });
});

describe('pixel <-> frame', () => {
  it('round-trips at any zoom and scroll', () => {
    for (const v of [{ scroll: 0, ppf: 1 }, { scroll: 37.5, ppf: 0.13 }, { scroll: 1000, ppf: 12 }]) {
      for (const f of [0, 1, 99, 1234]) {
        expect(xToFrame(frameToX(f, v), v)).toBe(f);
        expect(xToEdge(frameToX(f, v), v)).toBe(f);
      }
    }
  });

  it('xToFrame picks the cell containing x, xToEdge the nearest boundary', () => {
    const v = { scroll: 10, ppf: 4 };
    expect(frameToX(10, v)).toBe(0);
    expect(xToFrame(3.9, v)).toBe(10);
    expect(xToFrame(4, v)).toBe(11);
    expect(xToEdge(1.9, v)).toBe(10);
    expect(xToEdge(2.1, v)).toBe(11);
    expect(xToFrame(-1, v)).toBe(9);
  });

  it('zoomAt keeps the frame under the anchor', () => {
    const v = { scroll: 100, ppf: 2 };
    const z = zoomAt(v, 2, 300, 800, 0, 10000);
    expect(z.ppf).toBe(4);
    expect(xToFrame(300, z)).toBe(xToFrame(300, v));
  });

  it('zoom is bounded by fit and MAX_PPF, scroll is clamped', () => {
    const v = fitView(0, 1000, 500);
    expect(v).toEqual({ scroll: 0, ppf: 0.5 });
    expect(zoomAt(v, 0.1, 250, 500, 0, 1000)).toEqual({ scroll: 0, ppf: 0.5 });
    expect(zoomAt(v, 1e6, 0, 500, 0, 1000).ppf).toBe(MAX_PPF);
    expect(clampScroll(-50, 1, 500, 0, 1000)).toBe(0);
    expect(clampScroll(900, 1, 500, 0, 1000)).toBe(500);
    expect(clampScroll(-50, 1, 500, -100, 1000)).toBe(-50);
  });
});

describe('hitCutEdge', () => {
  const cuts = [
    { frame: 0, angle: 1 as const },
    { frame: 100, angle: 2 as const },
    { frame: 104, angle: 3 as const }
  ];

  it('finds the nearest movable edge within tolerance', () => {
    const v = { scroll: 0, ppf: 2 };
    expect(hitCutEdge(cuts, 200, v)).toBe(1);
    expect(hitCutEdge(cuts, 196, v)).toBe(1);
    expect(hitCutEdge(cuts, 207, v)).toBe(2);
    expect(hitCutEdge(cuts, 190, v)).toBeNull();
  });

  it('never returns cut 0', () => {
    expect(hitCutEdge(cuts, 0, { scroll: 0, ppf: 2 })).toBeNull();
  });

  it('follows scroll', () => {
    expect(hitCutEdge(cuts, 0, { scroll: 100, ppf: 2 })).toBe(1);
  });
});

describe('snapFrame', () => {
  it('snaps to the playhead within the pixel threshold, depending on zoom', () => {
    expect(snapFrame(103, [100], 2)).toBe(100); // 6 px
    expect(snapFrame(104, [100], 2)).toBe(104); // 8 px
    expect(snapFrame(110, [100], 0.5)).toBe(100); // 5 px when zoomed out
    expect(snapFrame(98, [100, 97], 4)).toBe(97);
    expect(snapFrame(50, [], 4)).toBe(50);
  });
});

describe('tickStep', () => {
  it('chooses frame steps when zoomed in, seconds and minutes when zoomed out', () => {
    expect(tickStep(MAX_PPF, fps25)).toBe(5);
    expect(tickStep(4, fps25)).toBe(25);
    expect(tickStep(0.5, fps25)).toBe(250);
    expect(tickStep(0.01, ntsc)).toBe(10 * 60 * 24);
    expect(tickStep(1e-6, fps25) * 1e-6).toBeGreaterThanOrEqual(80);
  });
});

describe('peaks', () => {
  it('maps clip frames to 10 ms windows', () => {
    expect(peakWindowAt(0, fps25)).toBe(0);
    expect(peakWindowAt(1, fps25)).toBe(4);
    expect(peakWindowAt(25, fps25)).toBe(100);
    expect(peakWindowAt(24, ntsc)).toBe(100); // 1.001 s -> window 100
  });

  it('peakRange takes min/max over the windows, null outside data', () => {
    const p = new Int16Array([-100, 200, -32767, 32767, -10, 10]);
    expect(peakRange(p, 0, 1)).toEqual([-100 / 32767, 200 / 32767]);
    expect(peakRange(p, 0, 3)).toEqual([-1, 1]);
    expect(peakRange(p, 2, 2)).toEqual([-10 / 32767, 10 / 32767]);
    expect(peakRange(p, 3, 5)).toBeNull();
    expect(peakRange(p, -5, 0)).toBeNull();
  });
});
