import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockApi, makeProject, type MockApi } from '../../../test/helpers';
import { initStore, resetStore, useStore } from './index';

let mock: MockApi;
let cleanup: () => void;
const s = () => useStore.getState();

beforeEach(() => {
  mock = installMockApi();
  resetStore();
  vi.useFakeTimers();
  cleanup = initStore({ saveDelayMs: 100 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('store', () => {
  it('creates a project from dropped files', async () => {
    await s().addMedia(['D:\\Concert\\a.mov', 'D:\\Concert\\b.mov']);
    const p = s().project!;
    expect(p.angles.map((a) => a.id)).toEqual([1, 2]);
    expect(p.cuts).toEqual([{ frame: 0, angle: 1 }]);
    expect(p.name.startsWith('Concert_')).toBe(true);
    expect(s().activeAngle).toBe(1);
  });

  it('cuts at the playhead, locks sync, undoes and redoes', () => {
    useStore.setState({ project: makeProject({ angles: 3 }) });
    s().seek(100);
    expect(s().cut(2)).toBe(true);
    expect(s().project!.syncLocked).toBe(true);
    expect(s().activeAngle).toBe(2);
    expect(s().cut(2)).toBe(false); // already active
    s().seek(200);
    s().pressAngle(3);
    expect(s().project!.cuts).toEqual([
      { frame: 0, angle: 1 },
      { frame: 100, angle: 2 },
      { frame: 200, angle: 3 }
    ]);
    s().undo();
    expect(s().project!.cuts).toHaveLength(2);
    s().redo();
    expect(s().project!.cuts).toHaveLength(3);
  });

  it('ignores an out-of-range angle and flashes it', () => {
    useStore.setState({ project: makeProject({ angles: 2, offsets: [0, 300] }) });
    s().seek(10);
    expect(s().cut(2)).toBe(false);
    expect(s().flash?.angle).toBe(2);
  });

  it('nudges offsets only while unlocked, with undo', () => {
    useStore.setState({ project: makeProject({ angles: 2 }) });
    s().nudge(2, 1);
    expect(s().project!.angles[1].clips[0].offsetFrames).toBe(1);
    s().undo();
    expect(s().project!.angles[1].clips[0].offsetFrames).toBe(0);
    s().lockSync();
    s().nudge(2, 1);
    expect(s().project!.angles[1].clips[0].offsetFrames).toBe(0);
  });

  it('pressAngle always cuts at the playhead, even with a plan selected', () => {
    useStore.setState({
      project: makeProject({ angles: 3, cuts: [{ frame: 0, angle: 1 }, { frame: 50, angle: 2 }] })
    });
    s().select(1);
    s().seek(80);
    s().pressAngle(3);
    expect(s().project!.cuts).toEqual([
      { frame: 0, angle: 1 },
      { frame: 50, angle: 2 },
      { frame: 80, angle: 3 }
    ]);
    s().setSegmentAngle(1, 3); // Shift+3 / right-click path
    expect(s().project!.cuts).toEqual([{ frame: 0, angle: 1 }, { frame: 50, angle: 3 }]);
  });

  it('"Couper" splits at the playhead, selects the right part, then a key sets its angle', () => {
    useStore.setState({ project: makeProject({ angles: 3 }) });
    s().seek(120);
    expect(s().split()).toBe(true);
    expect(s().project!.cuts).toEqual([{ frame: 0, angle: 1 }, { frame: 120, angle: 1 }]);
    expect(s().selection).toBe(1);
    expect(s().project!.syncLocked).toBe(true);
    expect(s().split()).toBe(false); // already a cut here
    s().pressAngle(3); // live cut on the split point: the right part takes angle 3
    expect(s().project!.cuts).toEqual([{ frame: 0, angle: 1 }, { frame: 120, angle: 3 }]);
    s().undo();
    s().undo();
    expect(s().project!.cuts).toEqual([{ frame: 0, angle: 1 }]);
  });

  it('autosaves after the debounce', async () => {
    useStore.setState({ project: makeProject({ name: 'Auto' }) });
    expect(s().saveState).toBe('pending');
    await vi.advanceTimersByTimeAsync(150);
    expect(mock.saved()?.name).toBe('Auto');
    expect(s().saveState).toBe('saved');
  });

  it('applies media progress by path', () => {
    useStore.setState({ project: makeProject({ angles: 1, proxyStatus: 'pending' }) });
    const path = s().project!.angles[0].clips[0].media.path;
    mock.emitMediaProgress({ path, proxy: { status: 'running', progress: 0.4 } });
    expect(s().project!.angles[0].clips[0].proxy.progress).toBe(0.4);
  });

  it('marks a missing file for "Relocaliser" (errorKind from media:add)', async () => {
    useStore.setState({ project: makeProject({ angles: 2 }) });
    mock.api.media.add = vi.fn(async () => ({
      clips: [],
      rejected: [{ path: s().project!.angles[1].clips[0].media.path, reason: 'Fichier introuvable.', errorKind: 'missing' as const }]
    }));
    await s().retryClip('a2c1');
    expect(s().project!.angles[1].clips[0].proxy).toMatchObject({ status: 'error', errorKind: 'missing' });
  });
});
