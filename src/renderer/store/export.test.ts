// The exported plan must show exactly what the app shows: for every playable project frame,
// the program angle and the source frame of the V5 item at that frame match the app.
import { afterEach, describe, expect, it } from 'vitest';
import { installMockApi, makeProject, synthPcm, type MockApi } from '../../../test/helpers';
import { angleAt } from '../../shared/edit/cuts';
import type { Project, TimelinePlan } from '../../shared/types';
import { initStore, resetStore, selectDuration, useStore } from './index';

const s = () => useStore.getState();
const SAMPLES_PER_FRAME = 8000 / 25;

let mock: MockApi;
let cleanup: () => void;

function setup(project: Project, pcm: Record<string, Int16Array> = {}) {
  mock = installMockApi({ syncPcm: pcm });
  resetStore();
  cleanup = initStore({ saveDelayMs: 1 });
  useStore.setState({ project, frame: 0, activeAngle: project.cuts[0].angle });
}
afterEach(() => cleanup());

async function exportedPlan(): Promise<TimelinePlan> {
  await s().exportToResolve();
  const calls = (mock.api.export.resolve as unknown as { mock: { calls: [TimelinePlan][] } }).mock.calls;
  return calls[calls.length - 1][0];
}

/** Frame by frame: app (cuts + offsets) vs plan (V5 items, Vk items). */
function expectPlanMatchesApp(p: Project, plan: TimelinePlan) {
  const shift = -Math.min(...p.angles.map((a) => a.offsetFrames));
  for (const a of p.angles) {
    const vk = plan.tracks.find((t) => t.kind === 'video' && t.index === a.id)!;
    expect(vk.items).toEqual([{ angle: a.id, srcIn: 0, srcOut: a.media.durationFrames, recIn: a.offsetFrames + shift }]);
  }
  const v5 = plan.tracks.find((t) => t.kind === 'video' && t.index === 5)!;
  const duration = selectDuration({ ...s(), project: p });
  for (let f = 0; f < duration; f++) {
    const angle = angleAt(p.cuts, f)!;
    const a = p.angles.find((x) => x.id === angle)!;
    const src = f - a.offsetFrames;
    const item = v5.items.find((it) => it.recIn <= f + shift && f + shift < it.recIn + it.srcOut - it.srcIn);
    if (src < 0 || src >= a.media.durationFrames) {
      expect(item, `frame ${f}: angle ${angle} out of range, gap expected`).toBeUndefined();
    } else {
      expect(item?.angle, `frame ${f}`).toBe(angle);
      expect(item!.srcIn + (f + shift - item!.recIn), `frame ${f}`).toBe(src);
    }
  }
}

describe('export matches the app', () => {
  it('after auto-sync then live cuts, selection change, delete, undo/redo', async () => {
    const project = makeProject({ angles: 4 });
    const lags = { 1: 0, 2: 37, 3: -112, 4: 250 };
    const pcm: Record<string, Int16Array> = {};
    for (const a of project.angles) {
      pcm[a.proxy.syncPcmPath!] = synthPcm({ offsetSamples: lags[a.id] * SAMPLES_PER_FRAME, noise: 0.02, seed: 5 });
    }
    setup(project, pcm);

    await s().runAutoSync();
    const synced = s().project!;
    expect(synced.angles.map((a) => a.offsetFrames)).toEqual([112, 149, 0, 362]);
    expect(synced.syncLocked).toBe(false);

    for (const [frame, angle] of [[160, 2], [230, 1], [380, 4], [450, 3], [520, 1], [640, 4]] as const) {
      s().seek(frame);
      expect(s().cut(angle)).toBe(true);
    }
    expect(s().project!.syncLocked).toBe(true);
    s().select(2);
    s().pressAngle(3); // segment 2 (from 230) becomes angle 3
    s().select(4);
    s().removeSelected();
    s().undo();
    s().redo();

    const p = s().project!;
    expect(p.cuts.length).toBeGreaterThan(4);
    expectPlanMatchesApp(p, await exportedPlan());
  });

  it('with a clip dragged before the timeline start (un-normalized offset)', async () => {
    const project = makeProject({
      angles: 3,
      offsets: [0, -40, 75],
      cuts: [
        { frame: 0, angle: 2 },
        { frame: 100, angle: 3 },
        { frame: 300, angle: 1 },
        { frame: 470, angle: 2 }
      ]
    });
    setup(project);
    expectPlanMatchesApp(s().project!, await exportedPlan());
  });
});
