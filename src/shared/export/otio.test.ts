import { describe, expect, it } from 'vitest';
import type { TimelinePlan } from '../types';
import { toOtio } from './otio';

// Same layout as the S4 spike that Resolve imported correctly (docs/DECISIONS.md).
const plan: TimelinePlan = {
  name: 'Concert',
  fps: { num: 25, den: 1 },
  durationFrames: 287,
  sources: [
    { id: 'a1c1', angle: 1, path: 'C:\\rushes\\cam1.mov', durationFrames: 250, startTimecode: '10:00:00:00' },
    { id: 'a2c1', angle: 2, path: 'C:\\rushes\\cam2.mov', durationFrames: 250 }
  ],
  tracks: [
    { kind: 'video', index: 1, name: 'Cam 1', items: [{ source: 0, srcIn: 0, srcOut: 250, recIn: 0 }] },
    { kind: 'video', index: 2, name: 'Cam 2', items: [{ source: 1, srcIn: 0, srcOut: 250, recIn: 37 }] },
    {
      kind: 'video',
      index: 5,
      name: 'MONTAGE',
      items: [
        { source: 1, srcIn: 43, srcOut: 123, recIn: 80 }, // deliberately out of order
        { source: 0, srcIn: 0, srcOut: 60, recIn: 0 },
        { source: 0, srcIn: 160, srcOut: 250, recIn: 160 }
      ]
    },
    { kind: 'audio', index: 1, name: 'Cam 1', items: [{ source: 0, srcIn: 0, srcOut: 250, recIn: 0 }] },
    { kind: 'audio', index: 2, name: 'Cam 2', items: [] }
  ]
};

const doc = JSON.parse(toOtio(plan)) as any;
const summary = (child: any) =>
  child.OTIO_SCHEMA === 'Gap.1'
    ? ['gap', child.source_range.duration.value]
    : [child.name, child.source_range.start_time.value, child.source_range.duration.value];

describe('toOtio', () => {
  it('is a Timeline.1 starting at 01:00:00:00 with one track per plan track', () => {
    expect(doc.OTIO_SCHEMA).toBe('Timeline.1');
    expect(doc.name).toBe('Concert');
    expect(doc.global_start_time).toEqual({ OTIO_SCHEMA: 'RationalTime.1', rate: 25, value: 90000 });
    expect(doc.tracks.OTIO_SCHEMA).toBe('Stack.1');
    expect(doc.tracks.children.map((t: any) => [t.OTIO_SCHEMA, t.kind, t.name])).toEqual([
      ['Track.1', 'Video', 'Cam 1'],
      ['Track.1', 'Video', 'Cam 2'],
      ['Track.1', 'Video', 'MONTAGE'],
      ['Track.1', 'Audio', 'Cam 1'],
      ['Track.1', 'Audio', 'Cam 2']
    ]);
  });

  it('fills offsets and holes with gaps, items sorted by recIn', () => {
    const [v1, v2, v5, a1, a2] = doc.tracks.children;
    expect(v2.children.map(summary)).toEqual([['gap', 37], ['cam2.mov', 0, 250]]);
    expect(v5.children.map(summary)).toEqual([
      ['cam1.mov', 900000, 60],
      ['gap', 20],
      ['cam2.mov', 43, 80],
      ['cam1.mov', 900160, 90]
    ]);
    expect(v1.children.map(summary)).toEqual([['cam1.mov', 900000, 250]]);
    expect(a1.children.map(summary)).toEqual([['cam1.mov', 900000, 250]]);
    expect(a2.children).toEqual([]);
  });

  it('applies the S4 rules: plain Windows path, source TC in available_range and source_range', () => {
    const clip = doc.tracks.children[2].children[3];
    expect(clip.OTIO_SCHEMA).toBe('Clip.1');
    expect(clip.media_reference.OTIO_SCHEMA).toBe('ExternalReference.1');
    expect(clip.media_reference.target_url).toBe('C:\\rushes\\cam1.mov');
    expect(clip.media_reference.available_range.start_time.value).toBe(900000);
    expect(clip.media_reference.available_range.duration.value).toBe(250);
    expect(clip.source_range.start_time.value).toBe(900000 + 160);
    const noTc = doc.tracks.children[2].children[2];
    expect(noTc.media_reference.target_url).toBe('C:\\rushes\\cam2.mov');
    expect(noTc.media_reference.available_range.start_time.value).toBe(0);
  });

  it('uses the float rate and NDF timecode base at 24000/1001', () => {
    const d = JSON.parse(
      toOtio({
        ...plan,
        fps: { num: 24000, den: 1001 },
        sources: [{ ...plan.sources[0], startTimecode: '01:00:00:00' }, plan.sources[1]]
      })
    );
    expect(d.global_start_time.rate).toBeCloseTo(23.976, 3);
    expect(d.global_start_time.value).toBe(86400);
    expect(d.tracks.children[0].children[0].source_range.start_time.value).toBe(86400);
  });

  it('rejects overlapping items', () => {
    const bad: TimelinePlan = {
      ...plan,
      tracks: [{ kind: 'video', index: 1, name: 'Cam 1', items: [{ source: 0, srcIn: 0, srcOut: 50, recIn: 0 }, { source: 0, srcIn: 0, srcOut: 50, recIn: 40 }] }]
    };
    expect(() => toOtio(bad)).toThrow();
  });
});
