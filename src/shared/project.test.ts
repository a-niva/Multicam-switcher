import { describe, expect, it } from 'vitest';
import { makeProject } from '../../test/helpers';
import { migrateProject } from './project';

const media = (path: string, durationFrames: number) => ({
  path, codec: 'h264', isRaw: false, width: 1920, height: 1080,
  fps: { num: 25, den: 1 }, durationFrames, hasAudio: true
});

describe('migrateProject', () => {
  it('turns a version 1 project (one file per angle) into one clip per angle', () => {
    const v1 = {
      version: 1,
      name: 'Concert_2611',
      fps: { num: 25, den: 1 },
      angles: [
        { id: 1, media: media('D:\\A.mp4', 500), proxy: { status: 'ready', progress: 1, videoPath: 'C:\\c\\1\\proxy.mp4' }, offsetFrames: 112 },
        { id: 3, media: media('D:\\C.mp4', 400), proxy: { status: 'pending', progress: 0 }, offsetFrames: 0, syncConfidence: 1.4 }
      ],
      cuts: [{ frame: 0, angle: 3 }, { frame: 200, angle: 1 }],
      syncLocked: true
    };
    expect(migrateProject(v1)).toEqual({
      version: 2,
      name: 'Concert_2611',
      fps: { num: 25, den: 1 },
      cuts: [{ frame: 0, angle: 3 }, { frame: 200, angle: 1 }],
      syncLocked: true,
      angles: [
        {
          id: 1,
          clips: [{ id: 'a1c1', media: media('D:\\A.mp4', 500), proxy: v1.angles[0].proxy, offsetFrames: 112 }]
        },
        {
          id: 3,
          clips: [{ id: 'a3c1', media: media('D:\\C.mp4', 400), proxy: v1.angles[1].proxy, offsetFrames: 0, syncConfidence: 1.4 }]
        }
      ]
    });
  });

  it('keeps a version 2 project as it is', () => {
    const p = makeProject({ angles: [{ clips: [{}, {}] }, {}] });
    expect(migrateProject(p)).toBe(p);
  });

  it('refuses anything that is not a project', () => {
    expect(migrateProject(null)).toBeNull();
    expect(migrateProject({ version: 3, name: 'x', fps: { num: 25, den: 1 }, angles: [], cuts: [] })).toBeNull();
    expect(migrateProject({ version: 1, name: 'x', fps: { num: 25, den: 1 }, angles: [{ id: 1 }], cuts: [] })).toBeNull();
    expect(migrateProject({ version: 2, name: 'x', fps: { num: 25, den: 1 }, angles: [{ id: 1 }], cuts: [] })).toBeNull();
  });
});
