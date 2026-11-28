// Several clips per camera: import and grouping, clip-by-clip sync, clip edits, export.
import { afterEach, describe, expect, it } from 'vitest';
import { installMockApi, makeProject, synthPcm, type MockApi } from '../../../test/helpers';
import { angleAt } from '../../shared/edit/cuts';
import { isUncertain } from '../../shared/edit/clips';
import { allClips, clipAt } from '../../shared/project';
import type { Project, TimelinePlan } from '../../shared/types';
import { initStore, resetStore, useStore } from './index';

const s = () => useStore.getState();
const SPF = 8000 / 25; // sync.pcm samples per frame
const layout = (p: Project) => p.angles.map((a) => [a.id, a.clips.map((c) => c.offsetFrames)]);
const findSync = (id: string) => allClips(s().project!).find((c) => c.id === id)!.sync!;

let mock: MockApi;
let cleanup: () => void = () => undefined;
function setup(project: Project | null, opts: Parameters<typeof installMockApi>[0] = {}) {
  mock = installMockApi(opts);
  resetStore();
  cleanup = initStore({ saveDelayMs: 1 });
  if (project) useStore.setState({ project, frame: 0, activeAngle: project.cuts[0]?.angle ?? null });
}
afterEach(() => cleanup());

/**
 * The fixture layout (scripts/make-fixtures.ps1, "multi" set), relative to camera 1:
 *   cam 1: one 500-frame clip at 0; cam 3: one 500-frame clip at -112; cam 4: at +250;
 *   cam 2: clip A (200 frames) at +37, a 100-frame hole, clip B (200 frames) at +337.
 * Before sync the clips are chained (cam 2: A at 0, B at 200).
 */
function multiProject() {
  const project = makeProject({
    angles: [
      { media: { durationFrames: 500 } },
      { clips: [{ media: { durationFrames: 200 } }, { media: { durationFrames: 200 } }] },
      { media: { durationFrames: 500 } },
      { media: { durationFrames: 500 } }
    ]
  });
  const lag: Record<string, [number, number]> = { a1c1: [0, 500], a2c1: [37, 200], a2c2: [337, 200], a3c1: [-112, 500], a4c1: [250, 500] };
  const pcm: Record<string, Int16Array> = {};
  for (const c of allClips(project)) {
    const [l, n] = lag[c.id];
    pcm[c.proxy.syncPcmPath!] = synthPcm({ offsetSamples: l * SPF, lengthSamples: n * SPF, noise: 0.02, seed: 9 });
  }
  return { project, pcm };
}

describe('sync, clip by clip', () => {
  it('finds both clips of a camera split in two with a hole, exactly', async () => {
    const { project, pcm } = multiProject();
    expect(layout(project)).toEqual([[1, [0]], [2, [0, 200]], [3, [0]], [4, [0]]]);
    setup(project, { syncPcm: pcm });
    await s().runAutoSync();
    const p = s().project!;
    expect(layout(p)).toEqual([[1, [112]], [2, [149, 449]], [3, [0]], [4, [362]]]);
    expect(allClips(p).some(isUncertain)).toBe(false);
    expect(allClips(p).every((c) => c.sync?.source === 'son' && c.sync.reliability > 0.9)).toBe(true);
    expect(p.cuts).toEqual([{ frame: 0, angle: 3 }]); // opens on the camera filming at 0
    // Stored frames follow the normalization: the best candidate is the clip's place.
    for (const c of allClips(p)) expect(c.sync!.candidates[0].offsetFrames, c.id).toBe(c.offsetFrames);
    // The concordance of every clip is computed after the sync: green where others film.
    const conc = s().concordance;
    expect(Object.keys(conc).sort()).toEqual(['a1c1', 'a2c1', 'a2c2', 'a3c1', 'a4c1']);
    expect(conc.a2c2.every((v) => v !== null && v > 0.8)).toBe(true);
  });

  it('a manual move marks the clip "Manuel" and refreshes its concordance (red when off)', async () => {
    const { project, pcm } = multiProject();
    setup(project, { syncPcm: pcm });
    await s().runAutoSync();
    s().setClipOffset('a2c2', 455);
    expect(findSync('a2c2').source).toBe('manuel');
    expect(findSync('a2c2').candidates[0].offsetFrames).toBe(449); // still offered in the panel
    await s().refreshConcordance();
    expect(s().concordance.a2c2.every((v) => v !== null && v < 0.3)).toBe(true);
    s().undo();
    expect(findSync('a2c2').source).toBe('son');
    await s().refreshConcordance();
    expect(s().concordance.a2c2.every((v) => v !== null && v > 0.8)).toBe(true);
  });

  it('places a camera that stopped (battery) by sound, helped by its clock, not end to end', async () => {
    // Camera 2 films [37, 237) then [737, 937) relative to camera 1: a 500-frame stop.
    const project = makeProject({
      angles: [
        { media: { durationFrames: 1200 } },
        {
          clips: [
            { media: { durationFrames: 200, createdAt: '2026-10-04T18:03:01.480Z' } },
            { media: { durationFrames: 200, createdAt: '2026-10-04T18:03:29.480Z' } }
          ]
        }
      ]
    });
    const pcm: Record<string, Int16Array> = {};
    const lag: Record<string, [number, number]> = { a1c1: [0, 1200], a2c1: [37, 200], a2c2: [737, 200] };
    for (const c of allClips(project)) {
      const [l, n] = lag[c.id];
      pcm[c.proxy.syncPcmPath!] = synthPcm({ offsetSamples: l * SPF, lengthSamples: n * SPF, noise: 0.02, seed: 3 });
    }
    setup(project, { syncPcm: pcm });
    await s().runAutoSync();
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [37, 737]]]);
    expect(findSync('a2c2').predictedOffsetFrames).toBe(737);
  });

  it('puts an overlapping clip of the same camera right after the better one, marked', async () => {
    const { project, pcm } = multiProject();
    // Clip B of camera 2 really starts at +100: it would overlap clip A ([37, 237)).
    pcm[project.angles[1].clips[1].proxy.syncPcmPath!] = synthPcm({ offsetSamples: 100 * SPF, lengthSamples: 200 * SPF, noise: 0.3, seed: 9 });
    setup(project, { syncPcm: pcm });
    await s().runAutoSync();
    const [a, b] = s().project!.angles[1].clips;
    expect(a.id).toBe('a2c1');
    expect(a.offsetFrames).toBe(149); // the better confidence keeps its place
    expect(b.offsetFrames).toBe(149 + 200); // the other one goes right after it
    expect(b.sync?.source).toBe('aucune');
    expect(isUncertain(b)).toBe(true);
  });

  it('leaves a clip without usable sound at its chained place, marked', async () => {
    const { project, pcm } = multiProject();
    pcm[project.angles[1].clips[1].proxy.syncPcmPath!] = synthPcm({ lengthSamples: 200 * SPF, seed: 777 }); // another scene
    setup(project, { syncPcm: pcm });
    await s().runAutoSync();
    const [a, b] = s().project!.angles[1].clips;
    expect([a.offsetFrames, b.offsetFrames]).toEqual([149, 349]);
    expect(isUncertain(b)).toBe(true);
    expect(isUncertain(a)).toBe(false);
  });

  it('exports what the app shows, frame by frame, across clips and holes', async () => {
    const { project, pcm } = multiProject();
    setup(project, { syncPcm: pcm });
    await s().runAutoSync();
    // [330, 500) on camera 2 spans the end of clip A (349), the hole and clip B (from 449).
    for (const [frame, angle] of [[150, 2], [300, 1], [330, 2], [500, 4], [600, 2]] as const) {
      s().seek(frame);
      expect(s().cut(angle)).toBe(true);
    }
    const p = s().project!;
    expect(p.cuts).toHaveLength(6);
    await s().exportToResolve();
    const calls = (mock.api.export.resolve as unknown as { mock: { calls: [TimelinePlan][] } }).mock.calls;
    const plan = calls[calls.length - 1][0];
    expect(plan.sources.map((x) => x.id)).toEqual(['a1c1', 'a2c1', 'a2c2', 'a3c1', 'a4c1']);
    const v5 = plan.tracks[4].items;
    for (let f = 0; f < plan.durationFrames; f++) {
      const angle = angleAt(p.cuts, f)!;
      const clip = clipAt(p.angles.find((a) => a.id === angle), f);
      const item = v5.find((it) => it.recIn <= f && f < it.recIn + it.srcOut - it.srcIn);
      if (!clip) expect(item, `frame ${f}`).toBeUndefined();
      else {
        expect(plan.sources[item!.source].id, `frame ${f}`).toBe(clip.id);
        expect(item!.srcIn + f - item!.recIn, `frame ${f}`).toBe(f - clip.offsetFrames);
      }
    }
  });
});

describe('import', () => {
  const folder = (cam: string, names: string[]) => names.map((n) => `D:\\Concert\\${cam}\\${n}`);

  it('groups dropped folders into cameras and chains the clips of each camera', async () => {
    setup(null, {
      folders: {
        'D:\\Concert\\cam1': folder('cam1', ['C0001.MP4']),
        'D:\\Concert\\cam2': folder('cam2', ['C0002.MP4', 'C0001.MP4'])
      },
      files: {
        'D:\\Concert\\cam2\\C0001.MP4': { durationFrames: 300, createdAt: '2026-10-04T18:00:00Z' },
        'D:\\Concert\\cam2\\C0002.MP4': { durationFrames: 200, createdAt: '2026-10-04T18:30:00Z' }
      }
    });
    await s().addMedia(['D:\\Concert\\cam1', 'D:\\Concert\\cam2']);
    const p = s().project!;
    expect(p.version).toBe(2);
    expect(p.name.startsWith('Concert_')).toBe(true);
    expect(p.angles.map((a) => [a.id, a.clips.map((c) => [c.media.path.split('\\').pop(), c.offsetFrames])])).toEqual([
      [1, [['C0001.MP4', 0]]],
      [2, [['C0001.MP4', 0], ['C0002.MP4', 300]]]
    ]);
  });

  it('refuses the cameras beyond the 4th with one sentence', async () => {
    setup(null);
    await s().addMedia([1, 2, 3, 4, 5].map((n) => `D:\\Concert\\cam${n}\\C0001.MP4`));
    expect(s().project!.angles).toHaveLength(4);
    expect(s().message).toBe("4 caméras au maximum : « cam5 » (1 clip) n'a pas été importé.");
  });

  it('a drop on a camera track adds after its last clip; a known file is not added twice', async () => {
    setup(makeProject({ angles: 2 }));
    await s().addMedia(['E:\\Autre\\MVI_0001.MP4', 'C:\\rushes\\cam1.mov'], { angle: 2 });
    const p = s().project!;
    expect(layout(p)).toEqual([[1, [0]], [2, [0, 500]]]);
    expect(s().message).toBe('Ce clip est déjà dans le projet.');
    s().undo(); // an import into an existing project is undoable
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [0]]]);
  });
});

describe('clip edits', () => {
  const twoClips = () =>
    makeProject({ angles: [{}, { clips: [{ offsetFrames: 0 }, { offsetFrames: 800 }] }], durationFrames: 500 });

  it('dragging moves one clip, stopped by its neighbours; ‹ › move the whole camera', () => {
    setup(twoClips());
    s().setClipOffset('a2c2', 600);
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [0, 600]]]);
    s().setClipOffset('a2c2', 100);
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [0, 500]]]);
    s().nudge(2, -3);
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [-3, 497]]]);
    s().lockSync();
    s().setClipOffset('a2c2', 900);
    s().nudge(2, 5);
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [-3, 497]]]);
  });

  it('"Déplacer vers la caméra N" and "Retirer ce clip", undoable', () => {
    setup(twoClips());
    s().moveClip('a2c2', 3); // new camera 3, same place
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [0]], [3, [800]]]);
    s().moveClip('a2c1', 1); // camera 1 is busy at [0, 500): goes after its last clip
    expect(layout(s().project!)).toEqual([[1, [0, 500]], [3, [800]]]);
    s().removeClip('a2c2');
    expect(layout(s().project!)).toEqual([[1, [0, 500]]]);
    s().undo();
    s().undo();
    expect(layout(s().project!)).toEqual([[1, [0]], [2, [0]], [3, [800]]]);
    s().redo();
    expect(layout(s().project!)).toEqual([[1, [0, 500]], [3, [800]]]);
  });

  it('a camera is available only where one of its clips films', () => {
    setup(twoClips());
    s().seek(600);
    expect(s().cut(2)).toBe(false); // hole between the two clips
    expect(s().flash?.angle).toBe(2);
    s().seek(850);
    expect(s().cut(2)).toBe(true);
  });

  it('media progress reaches every clip of that file', () => {
    setup(twoClips());
    mock.emitMediaProgress({ path: 'C:\\rushes\\cam2_2.mov', proxy: { status: 'running', progress: 0.3 } });
    expect(s().project!.angles[1].clips.map((c) => c.proxy.progress)).toEqual([1, 0.3]);
  });
});
