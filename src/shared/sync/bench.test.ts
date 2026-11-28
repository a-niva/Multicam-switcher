// Timing of the sync engine on long recordings. Skipped unless SYNC_BENCH=1:
//   $env:SYNC_BENCH=1; npx vitest run src/shared/sync/bench.test.ts
// Default: 3 cameras x 2 h (SYNC_BENCH_MIN to change the length), camera B in two clips.
import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { SyncEngineCore } from '../../renderer/workers/syncJob';

const SR = 8000;
const MIN = 60 * SR;
const fps = { num: 25, den: 1 };
const fr = (s: number) => Math.round(s / 320);
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const minutes = Number(env.SYNC_BENCH_MIN ?? 120);

describe.skipIf(!env.SYNC_BENCH)('sync benchmark', () => {
  it(`3 cameras x ${minutes} min`, () => {
    const len = minutes * MIN;
    const t0 = performance.now();
    const engine = new SyncEngineCore(SR);
    const half = Math.round(len / 2);
    const clips = [
      { id: 'A', angle: 1, start: 0, len },
      { id: 'B1', angle: 2, start: 5 * MIN, len: half - 5 * MIN },
      { id: 'B2', angle: 2, start: half + 5 * MIN, len: len - half - 5 * MIN }, // 5 min stop
      { id: 'C', angle: 3, start: -7 * MIN, len }
    ];
    for (const c of clips) {
      engine.load(c.id, synthPcm({ lengthSamples: c.len, offsetSamples: c.start, seed: 2, gain: c.angle === 1 ? 1 : 0.5, noise: 0.05, lowpass: c.angle === 3 ? 1200 : undefined }));
    }
    const t1 = performance.now();
    const res = engine.sync({
      fps,
      sampleRate: SR,
      clips: clips.map((c) => ({ id: c.id, angle: c.angle, durationFrames: fr(c.len), offsetFrames: 0 }))
    });
    const t2 = performance.now();
    const placed = new Map(res.map((r) => [r.id, r.offsetFrames!]));
    const conc = engine.concordance({
      fps,
      clips: clips.map((c) => ({ id: c.id, angle: c.angle, offsetFrames: placed.get(c.id)!, durationFrames: fr(c.len) })),
      targets: clips.map((c) => c.id)
    });
    const t3 = performance.now();
    console.log(
      `[bench] ${clips.length} clips, ${minutes} min/camera: synth ${((t1 - t0) / 1000).toFixed(1)} s, ` +
        `sync ${((t2 - t1) / 1000).toFixed(1)} s, concordance ${((t3 - t2) / 1000).toFixed(1)} s`
    );
    // A is the anchor (longest sound, first): it stays at 0.
    for (const c of clips) expect(placed.get(c.id), c.id).toBe(fr(c.start));
    expect(Object.values(conc).every((v) => v.some((x) => x !== null && x > 0.8))).toBe(true);
  }, 600000);
});
