import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import type { ClipSyncInfo } from '../types';
import { applyAngleSync, chainClips, clampClipOffset, isUncertain, markManual, resolveOverlaps, shiftSync, syncBadge, type ClipSync } from './clips';

const offsets = (cs: { id: string; offsetFrames: number }[]) => cs.map((c) => [c.id, c.offsetFrames]);
const son = (reliability: number): ClipSyncInfo => ({ source: 'son', reliability, candidates: [] });

/** Angle 1 with clips of 100 frames at the given offsets. */
function angle(o: number[], sync: (ClipSyncInfo | undefined)[] = []) {
  return makeProject({
    angles: [{ clips: o.map((offsetFrames, i) => ({ offsetFrames, ...(sync[i] ? { sync: sync[i] } : {}) })) }],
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
  it('keeps the surest clip in place and puts the other one right after, not synced', () => {
    const out = resolveOverlaps(angle([0, 50, 400], [son(0.6), son(0.9), son(0.9)]).clips);
    expect(offsets(out)).toEqual([['a1c2', 50], ['a1c1', 150], ['a1c3', 400]]);
    expect(out[1].sync).toMatchObject({ source: 'aucune', reliability: 0 });
    expect(isUncertain(out[1])).toBe(true);
    expect(out[0].sync).toEqual(son(0.9));
  });

  it('cascades when the moved clip hits the next one; a manual place beats the sound', () => {
    const manual: ClipSyncInfo = { source: 'manuel', reliability: 0, candidates: [] };
    const out = resolveOverlaps(angle([0, 60, 120], [manual, son(0.7), son(0.8)]).clips);
    // c2 overlaps c1 (manual) -> after it (100). It now overlaps c3 (firmer) -> after c3 (220).
    expect(offsets(out)).toEqual([['a1c1', 0], ['a1c3', 120], ['a1c2', 220]]);
  });
});

describe('applyAngleSync', () => {
  it('moves placed clips; a clip without a place stays chained after the previous one', () => {
    const a = angle([0, 100, 200]);
    const res = new Map<string, ClipSync>([
      ['a1c1', { offsetFrames: 40, sync: son(0.9) }],
      ['a1c2', { offsetFrames: null, sync: { source: 'aucune', reliability: 0, candidates: [{ offsetFrames: 900, score: 0.3 }] } }],
      ['a1c3', { offsetFrames: 500, sync: { source: 'heure', reliability: 0.3, candidates: [] } }]
    ]);
    const out = applyAngleSync(a, res).clips;
    expect(offsets(out)).toEqual([['a1c1', 40], ['a1c2', 140], ['a1c3', 500]]);
    expect(out.map((c) => c.sync!.source)).toEqual(['son', 'aucune', 'heure']);
    expect(out[1].sync!.candidates).toEqual([{ offsetFrames: 900, score: 0.3 }]); // kept for the panel
  });

  it('a leading clip without a place goes right before the next placed clip', () => {
    const out = applyAngleSync(angle([0, 100]), new Map([['a1c2', { offsetFrames: 300, sync: son(0.8) }]])).clips;
    expect(offsets(out)).toEqual([['a1c1', 200], ['a1c2', 300]]);
    expect(out[0].sync!.source).toBe('aucune');
  });

  it('nothing placed: the clips keep their places, uncertain', () => {
    const out = applyAngleSync(angle([0, 100]), new Map()).clips;
    expect(offsets(out)).toEqual([['a1c1', 0], ['a1c2', 100]]);
    expect(out.every(isUncertain)).toBe(true);
  });
});

describe('badges and manual moves', () => {
  it('short labels', () => {
    const c = angle([0]).clips[0];
    expect(syncBadge(c)).toBeNull();
    expect(syncBadge({ ...c, sync: son(0.968) })).toBe('Son · 97 %');
    expect(syncBadge({ ...c, sync: { source: 'heure', reliability: 0.3, candidates: [] } })).toBe('Heure · approx.');
    expect(syncBadge({ ...c, sync: { source: 'aucune', reliability: 0, candidates: [] } })).toBe('Incertain');
    expect(syncBadge(markManual({ ...c, sync: son(0.9) }))).toBe('Manuel');
    // Projects saved before: low confidence = uncertain.
    expect(syncBadge({ ...c, syncConfidence: 1.2 })).toBe('Incertain');
    expect(syncBadge({ ...c, syncConfidence: 8 })).toBeNull();
  });

  it('a manual move keeps the positions found, for the panel', () => {
    const s: ClipSyncInfo = { ...son(0.9), candidates: [{ offsetFrames: 10, score: 0.9 }], predictedOffsetFrames: 12, curveRange: [0, 50] };
    const m = markManual({ ...angle([0]).clips[0], sync: s });
    expect(m.sync).toEqual({ ...s, source: 'manuel' });
    expect(shiftSync(s, 5)).toEqual({ ...s, candidates: [{ offsetFrames: 15, score: 0.9 }], predictedOffsetFrames: 17, curveRange: [5, 55] });
  });
});
