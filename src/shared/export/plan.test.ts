import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import { buildTimelinePlan } from './plan';
import { toOtio } from './otio';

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
    const v1 = [{ source: 0, srcIn: 0, srcOut: 1000, recIn: 120 }];
    const v2 = [{ source: 1, srcIn: 0, srcOut: 900, recIn: 0 }];
    expect(buildTimelinePlan(project)).toEqual({
      name: 'Concert',
      fps,
      durationFrames: 1120,
      sources: [
        { id: 'a1c1', angle: 1, path: 'D:\\Rushes\\A001.MP4', durationFrames: 1000, startTimecode: '10:00:00:00' },
        { id: 'a2c1', angle: 2, path: 'D:\\Rushes\\C0001.MP4', durationFrames: 900 }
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
            { source: 0, srcIn: 0, srcOut: 300, recIn: 120 },
            { source: 1, srcIn: 420, srcOut: 720, recIn: 420 },
            { source: 0, srcIn: 600, srcOut: 700, recIn: 720 },
            { source: 1, srcIn: 820, srcOut: 900, recIn: 820 }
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
        const src = plan.sources[it.source];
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
      { source: 1, srcIn: 0, srcOut: 50, recIn: 50 },
      { source: 0, srcIn: 100, srcOut: 200, recIn: 100 }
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
    expect(plan.tracks[4].items).toEqual([{ source: 0, srcIn: 150, srcOut: 200, recIn: 150 }]);
    expect(plan.tracks[1].items).toEqual([{ source: 1, srcIn: 0, srcOut: 200, recIn: 300 }]);
    expect(plan.tracks[6]).toMatchObject({ kind: 'audio', index: 2, items: [] });
  });

  it('places an angle on its own track index (angles 1 and 3 only)', () => {
    const p = makeProject({ angles: [{ id: 1 }, { id: 3, offsetFrames: 10 }], durationFrames: 100 });
    const plan = buildTimelinePlan(p);
    expect(plan.sources.map((s) => s.angle)).toEqual([1, 3]);
    expect(plan.tracks[2].items).toEqual([{ source: 1, srcIn: 0, srcOut: 100, recIn: 10 }]);
    expect(plan.tracks[1].items).toEqual([]);
    expect(plan.tracks.map((t) => `${t.kind[0]}${t.index}`)).toEqual(['v1', 'v2', 'v3', 'v4', 'v5', 'a1', 'a2', 'a3', 'a4']);
  });
});

/**
 * GOLDEN, checked by hand: a camera made of several clips.
 * Angle 1: one clip a1c1 [0, 500). Angle 2: a2c1 (200 frames) at 100 -> [100, 300),
 * a2c2 (100 frames, no audio) at 300 -> [300, 400) right after it, hole [400, 450),
 * a2c3 (150 frames) at 450 -> [450, 600). shift = 0, duration = 600.
 * sources: 0 a1c1, 1 a2c1, 2 a2c2, 3 a2c3 (by angle, then position).
 * Cuts 0:1, 200:2, 520:1:
 *   [0, 200)   angle 1 -> a1c1 frames [0, 200)
 *   [200, 520) angle 2 -> a2c1 [200, 300) = clip frames [100, 200)
 *                         a2c2 [300, 400) = clip frames [0, 100)      (cut on the clip boundary at 300)
 *                         hole [400, 450): nothing
 *                         a2c3 [450, 520) = clip frames [0, 70)       (cut on the hole)
 *   [520, 600) angle 1 -> a1c1 ends at 500: nothing
 */
describe('buildTimelinePlan, several clips per camera', () => {
  const project = makeProject({
    angles: [
      { media: { durationFrames: 500 } },
      {
        clips: [
          { offsetFrames: 100, media: { durationFrames: 200 } },
          { offsetFrames: 300, media: { durationFrames: 100, hasAudio: false } },
          { offsetFrames: 450, media: { durationFrames: 150 } }
        ]
      }
    ],
    cuts: [
      { frame: 0, angle: 1 },
      { frame: 200, angle: 2 },
      { frame: 520, angle: 1 }
    ]
  });
  const plan = buildTimelinePlan(project);

  it('has one source per clip and every clip of a camera on its track', () => {
    expect(plan.durationFrames).toBe(600);
    expect(plan.sources).toEqual([
      { id: 'a1c1', angle: 1, path: 'C:\\rushes\\cam1.mov', durationFrames: 500 },
      { id: 'a2c1', angle: 2, path: 'C:\\rushes\\cam2_1.mov', durationFrames: 200 },
      { id: 'a2c2', angle: 2, path: 'C:\\rushes\\cam2_2.mov', durationFrames: 100 },
      { id: 'a2c3', angle: 2, path: 'C:\\rushes\\cam2_3.mov', durationFrames: 150 }
    ]);
    expect(plan.tracks[0].items).toEqual([{ source: 0, srcIn: 0, srcOut: 500, recIn: 0 }]);
    expect(plan.tracks[1].items).toEqual([
      { source: 1, srcIn: 0, srcOut: 200, recIn: 100 },
      { source: 2, srcIn: 0, srcOut: 100, recIn: 300 },
      { source: 3, srcIn: 0, srcOut: 150, recIn: 450 }
    ]);
    // A2: the silent clip is left out.
    expect(plan.tracks[6].items).toEqual([
      { source: 1, srcIn: 0, srcOut: 200, recIn: 100 },
      { source: 3, srcIn: 0, srcOut: 150, recIn: 450 }
    ]);
  });

  it('cuts the montage on clip boundaries and leaves holes empty (golden V5)', () => {
    expect(plan.tracks[4].items).toEqual([
      { source: 0, srcIn: 0, srcOut: 200, recIn: 0 },
      { source: 1, srcIn: 100, srcOut: 200, recIn: 200 },
      { source: 2, srcIn: 0, srcOut: 100, recIn: 300 },
      { source: 3, srcIn: 0, srcOut: 70, recIn: 450 }
    ]);
  });

  it('gives an OTIO with gaps for the hole and the late start', () => {
    const doc = JSON.parse(toOtio(plan));
    const v2 = doc.tracks.children[1].children.map((c: { OTIO_SCHEMA: string; name: string; source_range: { duration: { value: number } } }) =>
      c.OTIO_SCHEMA === 'Gap.1' ? `gap ${c.source_range.duration.value}` : `${c.name} ${c.source_range.duration.value}`
    );
    expect(v2).toEqual(['gap 100', 'cam2_1.mov 200', 'cam2_2.mov 100', 'gap 50', 'cam2_3.mov 150']);
    const v5 = doc.tracks.children[4].children.map((c: { OTIO_SCHEMA: string; name: string; source_range: { start_time: { value: number }; duration: { value: number } } }) =>
      c.OTIO_SCHEMA === 'Gap.1' ? `gap ${c.source_range.duration.value}` : `${c.name} ${c.source_range.start_time.value}+${c.source_range.duration.value}`
    );
    expect(v5).toEqual(['cam1.mov 0+200', 'cam2_1.mov 100+100', 'cam2_2.mov 0+100', 'gap 50', 'cam2_3.mov 0+70']);
  });
});
