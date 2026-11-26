import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import { applyAngleSync, chainClips, clampClipOffset, isUncertain, NOT_SYNCED, resolveOverlaps, type ClipSync } from './clips';

const offsets = (cs: { id: string; offsetFrames: number }[]) => cs.map((c) => [c.id, c.offsetFrames]);

/** Angle 1 with 3 clips of 100 frames at the given offsets. */
function angle(o: number[], conf: (number | undefined)[] = []) {
  return makeProject({
    angles: [{ clips: o.map((offsetFrames, i) => ({ offsetFrames, syncConfidence: conf[i] })) }],
    durationFrames: 100
  }).angles[0];
}

describe('chainClips', () => {
  it('places clips end to end from a start frame', () => {
    expect(offsets(chainClips(angle([0, 0, 0]).clips, 50))).toEqual([['a1c1', 50], ['a1c2', 150], ['a1c3', 250]]);
  });
});

describe('clampClipOffset (dragging one clip)', () => {
  const a = angle([0, 150, 400]);
  it('moves freely inside the holes', () => {
    expect(clampClipOffset(a, 'a1c2', 170)).toBe(170);
  });
  it('stops against its neighbours', () => {
    expect(clampClipOffset(a, 'a1c2', 50)).toBe(100);
    expect(clampClipOffset(a, 'a1c2', 390)).toBe(300);
    expect(clampClipOffset(a, 'a1c1', -500)).toBe(-500); // nothing before the first clip
    expect(clampClipOffset(a, 'a1c3', 10_000)).toBe(10_000);
  });
});

describe('resolveOverlaps', () => {
  it('keeps the best confidence in place and puts the other one right after, not synced', () => {
    const out = resolveOverlaps(angle([0, 50, 400], [5, 9, 9]).clips);
    expect(offsets(out)).toEqual([['a1c2', 50], ['a1c1', 150], ['a1c3', 400]]);
    expect(out[1].syncConfidence).toBe(NOT_SYNCED);
    expect(isUncertain(out[1])).toBe(true);
    expect(out[0].syncConfidence).toBe(9);
  });

  it('cascades when the moved clip hits the next one; the reference (no confidence) never moves', () => {
    const out = resolveOverlaps(angle([0, 60, 120], [undefined, 3, 4]).clips);
    // c2 overlaps the reference -> after it (100). It now overlaps c3 (120, conf 4 > 1) -> after c3 (220).
    expect(offsets(out)).toEqual([['a1c1', 0], ['a1c3', 120], ['a1c2', 220]]);
  });
});

describe('applyAngleSync', () => {
  it('moves synced clips; an unsynced clip stays chained after the previous one, marked', () => {
    const a = angle([0, 100, 200]);
    const res = new Map<string, ClipSync>([
      ['a1c1', { offsetFrames: 40, confidence: 9 }],
      ['a1c2', { offsetFrames: 900, confidence: 1.3 }], // too weak: not used
      ['a1c3', { offsetFrames: 500, confidence: 7 }]
    ]);
    const out = applyAngleSync(a, res).clips;
    expect(offsets(out)).toEqual([['a1c1', 40], ['a1c2', 140], ['a1c3', 500]]);
    expect(out.map((c) => c.syncConfidence)).toEqual([9, 1.3, 7]);
  });

  it('a leading clip without audio goes right before the next synced clip', () => {
    const out = applyAngleSync(angle([0, 100]), new Map([['a1c2', { offsetFrames: 300, confidence: 8 }]])).clips;
    expect(offsets(out)).toEqual([['a1c1', 200], ['a1c2', 300]]);
    expect(out[0].syncConfidence).toBe(NOT_SYNCED);
  });

  it('nothing synced: the clips keep their places', () => {
    const out = applyAngleSync(angle([0, 100]), new Map()).clips;
    expect(offsets(out)).toEqual([['a1c1', 0], ['a1c2', 100]]);
    expect(out.every(isUncertain)).toBe(true);
  });
});
