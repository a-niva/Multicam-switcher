import { afterEach, describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { getSyncEngine, resetSyncEngine } from './syncClient';
import { SyncEngineCore, type EngineReply } from './syncJob';

const fps = { num: 25, den: 1 };
afterEach(() => resetSyncEngine());

describe('sync engine', () => {
  it('keeps the PCM it was sent and places the clips by id (no-Worker fallback)', async () => {
    const engine = getSyncEngine();
    engine.load('1', 'a.pcm', synthPcm({ lengthSamples: 80000 }));
    engine.load('2', 'b.pcm', synthPcm({ lengthSamples: 40000, offsetSamples: 800 * 4 }));
    engine.load('3', 'c.pcm', synthPcm({ lengthSamples: 40000, offsetSamples: -2960 }));
    expect(engine.loadedKey('2')).toBe('b.pcm');
    const progress: number[] = [];
    const res = await engine.sync(
      {
        fps,
        sampleRate: 8000,
        clips: ['1', '2', '3'].map((id, i) => ({ id, angle: i + 1, durationFrames: id === '1' ? 250 : 125, offsetFrames: 0 }))
      },
      (p) => progress.push(p)
    );
    expect(res.map((r) => [r.id, r.offsetFrames, r.sync.source])).toEqual([
      ['1', 0, 'son'],
      ['2', 10, 'son'],
      ['3', -9, 'son']
    ]);
    expect(progress[progress.length - 1]).toBe(1);
    const conc = await engine.concordance({
      fps,
      clips: res.map((r, i) => ({ id: r.id, angle: i + 1, offsetFrames: r.offsetFrames!, durationFrames: r.id === '1' ? 250 : 125 })),
      targets: ['2']
    });
    expect(Object.keys(conc)).toEqual(['2']);
    expect(conc['2'].length).toBe(3);
    engine.drop(['2']);
    expect(engine.loadedKey('2')).toBeUndefined();
  });

  it('answers worker messages: progress, then the result or the error', () => {
    const core = new SyncEngineCore(8000);
    const replies: EngineReply[] = [];
    core.handle({ type: 'load', id: 'a', pcm: synthPcm({ lengthSamples: 16000 }) }, (r) => replies.push(r));
    core.handle({ type: 'concordance', reqId: 7, request: { fps, clips: [{ id: 'a', angle: 1, offsetFrames: 0, durationFrames: 50 }], targets: ['a'] } }, (r) =>
      replies.push(r)
    );
    expect(replies).toEqual([{ type: 'result', reqId: 7, ok: true, value: { a: [null] } }]);
    core.handle({ type: 'sync', reqId: 8, request: null as never }, (r) => replies.push(r));
    expect(replies[replies.length - 1]).toMatchObject({ type: 'result', reqId: 8, ok: false });
  });
});
