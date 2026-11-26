import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import { buildTimelinePlan } from './plan';

const fps = { num: 24000, den: 1001 };

/**
 * GOLDEN, checked by hand.
 * Angle 1: 1000 frames, offset 0, TC 10:00:00:00. Angle 2: 900 frames, offset -120 (started
 * 120 frames earlier: covers project frames [-120, 780)).
 * shift = 120 -> angle 1 at 120, angle 2 at 0, duration = max(1120, 900) = 1120.
 * Cuts (project frames) 0:1, 300:2, 600:1, 700:2 -> shifted 120, 420, 720, 820.
 *   [120, 420) angle 1 -> clip frames [0, 300)
 *   [420, 720) angle 2 -> clip frames [420, 720)   (project frame 300 = clip 2 frame 420)
 *   [720, 820) angle 1 -> clip frames [600, 700)
 *   [820,1120) angle 2 -> clip 2 ends at 900: trimmed to [820, 900), clip frames [820, 900)
 */
describe('buildTimelinePlan', () => {
  const project = makeProject({
    name: 'Concert',
    fps,
    angles: [
      { media: { durationFrames: 1000, startTimecode: '10:00:00:00', path: 'D:\\Rushes\\A001.MP4' } },
      { offsetFrames: -120, media: { durationFrames: 900, path: 'D:\\Rushes\\C0001.MP4' } }
    ],
    cuts: [
      { frame: 0, angle: 1 },
      { frame: 300, angle: 2 },
      { frame: 600, angle: 1 },
      { frame: 700, angle: 2 }
    ]
  });

  it('matches the golden plan (2 angles, 3 cuts, negative offset, 24000/1001)', () => {
    const v1 = [{ angle: 1, srcIn: 0, srcOut: 1000, recIn: 120 }];
    const v2 = [{ angle: 2, srcIn: 0, srcOut: 900, recIn: 0 }];
    expect(buildTimelinePlan(project)).toEqual({
      name: 'Concert',
      fps,
      durationFrames: 1120,
      sources: [
        { angle: 1, path: 'D:\\Rushes\\A001.MP4', durationFrames: 1000, startTimecode: '10:00:00:00' },
        { angle: 2, path: 'D:\\Rushes\\C0001.MP4', durationFrames: 900 }
      ],
      tracks: [
        { kind: 'video', index: 1, name: 'Cam 1', items: v1 },
        { kind: 'video', index: 2, name: 'Cam 2', items: v2 },
        { kind: 'video', index: 3, name: 'Cam 3', items: [] },
        { kind: 'video', index: 4, name: 'Cam 4', items: [] },
        {
          kind: 'video',
          index: 5,
          name: 'MONTAGE',
          items: [
            { angle: 1, srcIn: 0, srcOut: 300, recIn: 120 },
            { angle: 2, srcIn: 420, srcOut: 720, recIn: 420 },
            { angle: 1, srcIn: 600, srcOut: 700, recIn: 720 },
            { angle: 2, srcIn: 820, srcOut: 900, recIn: 820 }
          ]
        },
        { kind: 'audio', index: 1, name: 'Cam 1', items: v1 },
        { kind: 'audio', index: 2, name: 'Cam 2', items: v2 },
        { kind: 'audio', index: 3, name: 'Cam 3', items: [] },
        { kind: 'audio', index: 4, name: 'Cam 4', items: [] }
      ]
    });
  });

  it('every item is valid for AppendToTimeline (0 <= srcIn < srcOut <= frames, no overlap)', () => {
    const plan = buildTimelinePlan(project);
    for (const t of plan.tracks) {
      let end = 0;
      for (const it of t.items) {
        const src = plan.sources.find((s) => s.angle === it.angle)!;
        expect(Number.isInteger(it.srcIn) && Number.isInteger(it.recIn)).toBe(true);
        expect(0 <= it.srcIn && it.srcIn < it.srcOut && it.srcOut <= src.durationFrames).toBe(true);
        expect(it.recIn).toBeGreaterThanOrEqual(end);
        end = it.recIn + it.srcOut - it.srcIn;
        expect(end).toBeLessThanOrEqual(plan.durationFrames);
      }
    }
  });

  it('trims a segment whose angle starts later and leaves a gap', () => {
    const p = makeProject({ offsets: [0, 50], durationFrames: 200, cuts: [{ frame: 0, angle: 2 }, { frame: 100, angle: 1 }] });
    expect(buildTimelinePlan(p).tracks[4].items).toEqual([
      { angle: 2, srcIn: 0, srcOut: 50, recIn: 50 },
      { angle: 1, srcIn: 100, srcOut: 200, recIn: 100 }
    ]);
  });

  it('drops segments entirely out of their clip and audio items of silent clips', () => {
    const p = makeProject({
      angles: [{}, { offsetFrames: 300, media: { hasAudio: false } }],
      durationFrames: 200,
      cuts: [{ frame: 0, angle: 2 }, { frame: 150, angle: 1 }]
    });
    const plan = buildTimelinePlan(p);
    expect(plan.durationFrames).toBe(500);
    expect(plan.tracks[4].items).toEqual([{ angle: 1, srcIn: 150, srcOut: 200, recIn: 150 }]);
    expect(plan.tracks[1].items).toEqual([{ angle: 2, srcIn: 0, srcOut: 200, recIn: 300 }]);
    expect(plan.tracks[6]).toMatchObject({ kind: 'audio', index: 2, items: [] });
  });

  it('places an angle on its own track index (angles 1 and 3 only)', () => {
    const p = makeProject({ angles: [{ id: 1 }, { id: 3, offsetFrames: 10 }], durationFrames: 100 });
    const plan = buildTimelinePlan(p);
    expect(plan.sources.map((s) => s.angle)).toEqual([1, 3]);
    expect(plan.tracks[2].items).toEqual([{ angle: 3, srcIn: 0, srcOut: 100, recIn: 10 }]);
    expect(plan.tracks[1].items).toEqual([]);
    expect(plan.tracks.map((t) => `${t.kind[0]}${t.index}`)).toEqual(['v1', 'v2', 'v3', 'v4', 'v5', 'a1', 'a2', 'a3', 'a4']);
  });
});
