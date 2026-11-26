import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import type { AngleId, Cut } from '../types';
import {
  angleAt,
  cutAt,
  isAngleAvailable,
  moveCutEdge,
  normalize,
  projectDurationFrames,
  removeSegment,
  segmentIndexAt,
  setSegmentAngle,
  splitAt,
  toSegments
} from './cuts';

const c = (frame: number, angle: AngleId): Cut => ({ frame, angle });
const base = [c(0, 1), c(100, 2), c(200, 3), c(300, 2)];

/** The JSDoc invariants of cuts.ts. */
function expectValid(cuts: Cut[]): void {
  if (cuts.length === 0) return;
  expect(cuts[0].frame).toBe(0);
  for (let i = 0; i < cuts.length; i++) {
    expect(Number.isInteger(cuts[i].frame)).toBe(true);
    if (i > 0) expect(cuts[i].frame).toBeGreaterThan(cuts[i - 1].frame);
  }
}

describe('normalize', () => {
  it('rounds, sorts, forces the first cut to 0 and keeps same-angle neighbours (splits)', () => {
    const out = normalize([c(200.4, 2), c(50, 1), c(120, 1), c(99.6, 3), c(300, 2)]);
    expect(out).toEqual([c(0, 1), c(100, 3), c(120, 1), c(200, 2), c(300, 2)]);
    expectValid(out);
  });

  it('keeps the last cut at a given frame, clamps negatives, drops NaN', () => {
    expect(normalize([c(-5, 3), c(0, 1), c(10, 2), c(10, 4), c(NaN, 3)])).toEqual([c(0, 1), c(10, 4)]);
    expect(normalize([])).toEqual([]);
  });

  it('does not mutate its argument', () => {
    const input = [c(10, 2), c(0, 1)];
    normalize(input);
    expect(input).toEqual([c(10, 2), c(0, 1)]);
  });
});

describe('segmentIndexAt / angleAt', () => {
  it('maps frames to segments (cut frame belongs to the new segment)', () => {
    expect(segmentIndexAt(base, 0)).toBe(0);
    expect(segmentIndexAt(base, 99)).toBe(0);
    expect(segmentIndexAt(base, 100)).toBe(1);
    expect(segmentIndexAt(base, 10_000)).toBe(3);
    expect(segmentIndexAt(base, -3)).toBe(0);
    expect(segmentIndexAt([], 5)).toBe(-1);
    expect(angleAt(base, 250)).toBe(3);
    expect(angleAt([], 0)).toBeNull();
  });
});

describe('cutAt', () => {
  it('inserts a cut inside a segment', () => {
    const out = cutAt(base, 150, 4);
    expect(out).toEqual([c(0, 1), c(100, 2), c(150, 4), c(200, 3), c(300, 2)]);
    expectValid(out);
  });

  it('ignores a cut to the angle already on program (same reference)', () => {
    expect(cutAt(base, 150, 2)).toBe(base);
  });

  it('on an existing cut replaces its angle and merges', () => {
    // segment 200-300 becomes 2, neighbours 100-200 and 300- are 2 too
    expect(cutAt(base, 200, 2)).toEqual([c(0, 1), c(100, 2)]);
    expect(cutAt(base, 0, 3)).toEqual([c(0, 3), c(100, 2), c(200, 3), c(300, 2)]);
  });

  it('merges with the next segment when it has the same angle', () => {
    expect(cutAt(base, 250, 2)).toEqual([c(0, 1), c(100, 2), c(200, 3), c(250, 2)]);
    expect(cutAt([c(0, 1), c(100, 2)], 50, 2)).toEqual([c(0, 1), c(50, 2)]);
  });

  it('starts a montage on empty cuts and rounds / clamps the frame', () => {
    expect(cutAt([], 42, 3)).toEqual([c(0, 3)]);
    expect(cutAt([c(0, 1)], 10.6, 2)).toEqual([c(0, 1), c(11, 2)]);
    expect(cutAt([c(0, 1)], -4, 2)).toEqual([c(0, 2)]);
    expect(cutAt(base, NaN, 4)).toBe(base);
  });
});

describe('setSegmentAngle', () => {
  it('changes one segment and merges both neighbours', () => {
    const out = setSegmentAngle(base, 2, 2);
    expect(out).toEqual([c(0, 1), c(100, 2)]);
    expectValid(out);
    expect(setSegmentAngle(base, 0, 4)).toEqual([c(0, 4), c(100, 2), c(200, 3), c(300, 2)]);
  });

  it('returns the same reference for a no-op or an invalid index', () => {
    expect(setSegmentAngle(base, 1, 2)).toBe(base);
    expect(setSegmentAngle(base, 9, 1)).toBe(base);
    expect(setSegmentAngle(base, -1, 1)).toBe(base);
  });
});

describe('removeSegment', () => {
  it('extends the previous segment and merges', () => {
    expect(removeSegment(base, 1)).toEqual([c(0, 1), c(200, 3), c(300, 2)]);
    // removing 3 between two 2s merges them
    expect(removeSegment(base, 2)).toEqual([c(0, 1), c(100, 2)]);
    expect(removeSegment(base, 3)).toEqual([c(0, 1), c(100, 2), c(200, 3)]);
  });

  it('removing segment 0 makes the next start at 0; the only segment stays', () => {
    expect(removeSegment(base, 0)).toEqual([c(0, 2), c(200, 3), c(300, 2)]);
    const one = [c(0, 1)];
    expect(removeSegment(one, 0)).toBe(one);
    expect(removeSegment(base, 7)).toBe(base);
  });
});

describe('moveCutEdge', () => {
  it('moves a cut, clamped strictly between its neighbours', () => {
    expect(moveCutEdge(base, 2, 150)).toEqual([c(0, 1), c(100, 2), c(150, 3), c(300, 2)]);
    expect(moveCutEdge(base, 2, 50)[2].frame).toBe(101);
    expect(moveCutEdge(base, 2, 999)[2].frame).toBe(299);
    expect(moveCutEdge(base, 3, 999, 400)[3].frame).toBe(399);
    expect(moveCutEdge(base, 3, 999)[3].frame).toBe(999);
    expect(moveCutEdge(base, 1, 120.4)[1].frame).toBe(120);
    expectValid(moveCutEdge(base, 2, -50));
  });

  it('never moves cut 0 and returns the same reference when nothing changes', () => {
    expect(moveCutEdge(base, 0, 30)).toBe(base);
    expect(moveCutEdge(base, 2, 200)).toBe(base);
    expect(moveCutEdge(base, 5, 10)).toBe(base);
    expect(moveCutEdge(base, 2, NaN)).toBe(base);
    const tight = [c(0, 1), c(1, 2)];
    expect(moveCutEdge(tight, 1, 5, 2)).toBe(tight); // only frame 1 allowed
    expect(moveCutEdge(tight, 1, 5, 1)).toBe(tight); // no room at all
  });
});

describe('toSegments', () => {
  it('gives contiguous segments ending at the project end', () => {
    expect(toSegments(base, 350)).toEqual([
      { index: 0, start: 0, end: 100, angle: 1 },
      { index: 1, start: 100, end: 200, angle: 2 },
      { index: 2, start: 200, end: 300, angle: 3 },
      { index: 3, start: 300, end: 350, angle: 2 }
    ]);
  });

  it('drops and truncates segments past the end', () => {
    expect(toSegments(base, 250)).toEqual([
      { index: 0, start: 0, end: 100, angle: 1 },
      { index: 1, start: 100, end: 200, angle: 2 },
      { index: 2, start: 200, end: 250, angle: 3 }
    ]);
    expect(toSegments(base, 0)).toEqual([]);
    expect(toSegments([], 100)).toEqual([]);
  });
});

describe('projectDurationFrames / isAngleAvailable', () => {
  const p = makeProject({ angles: 3, durationFrames: 500, offsets: [0, 37, 250] });

  it('timeline ends with the last clip', () => {
    expect(projectDurationFrames(p.angles)).toBe(750);
    expect(projectDurationFrames([])).toBe(0);
    expect(projectDurationFrames(makeProject({ offsets: [-100, -50] }).angles)).toBe(450);
  });

  it('an angle is available inside [offset, offset + duration)', () => {
    expect(isAngleAvailable(p, 2, 36)).toBe(false);
    expect(isAngleAvailable(p, 2, 37)).toBe(true);
    expect(isAngleAvailable(p, 2, 536)).toBe(true);
    expect(isAngleAvailable(p, 2, 537)).toBe(false);
    expect(isAngleAvailable(p, 4, 100)).toBe(false); // absent angle
  });
});

describe('splitAt (Couper)', () => {
  it('splits the plan under the frame, both sides keep the angle', () => {
    const out = splitAt(base, 150);
    expect(out).toEqual([c(0, 1), c(100, 2), c(150, 2), c(200, 3), c(300, 2)]);
    expectValid(out);
  });

  it('is a no-op at 0, on an existing cut, on empty cuts or a bad frame', () => {
    expect(splitAt(base, 0)).toBe(base);
    expect(splitAt(base, 200)).toBe(base);
    expect(splitAt([], 10)).toEqual([]);
    expect(splitAt(base, NaN)).toBe(base);
  });

  it('then a new angle on one side keeps the split; back to the same angle merges it', () => {
    const split = splitAt(base, 150);
    const changed = setSegmentAngle(split, 2, 4);
    expect(changed).toEqual([c(0, 1), c(100, 2), c(150, 4), c(200, 3), c(300, 2)]);
    expect(setSegmentAngle(changed, 2, 2)).toEqual(base);
  });

  it('a split elsewhere survives edits on other plans', () => {
    const split = splitAt(base, 350); // [.., 300:2, 350:2]
    expect(setSegmentAngle(split, 0, 4)).toEqual([c(0, 4), c(100, 2), c(200, 3), c(300, 2), c(350, 2)]);
    expect(removeSegment(split, 1)).toEqual([c(0, 1), c(200, 3), c(300, 2), c(350, 2)]);
  });
});