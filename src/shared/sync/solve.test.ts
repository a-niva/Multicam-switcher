import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { AudioIndex } from './match';
import { solveSync, SYNC_RELIABILITY_THRESHOLD, type SolveClip, type SolvePlacement } from './solve';

const SR = 8000;
const S = SR; // samples per second
const MIN = 60 * S;
const fps = { num: 25, den: 1 };
const SPF = SR / 25;
const T0 = Date.parse('2026-10-04T18:00:00Z');
/** Frames of a sample position. */
const fr = (samples: number) => Math.round(samples / SPF);

/** One camera clip cut from the common scene: starts at `start` samples, lasts `len` samples. */
function cut(start: number, len: number, opts: Parameters<typeof synthPcm>[0] = {}): Int16Array {
  return synthPcm({ seed: 11, ...opts, offsetSamples: start, lengthSamples: len });
}

function run(clips: (SolveClip & { pcm?: Int16Array })[]): Map<string, SolvePlacement> {
  const idx = new AudioIndex(SR);
  for (const c of clips) if (c.pcm) idx.set(c.id, c.pcm);
  const out = solveSync({ fps, sampleRate: SR, clips }, idx);
  return new Map(out.map((p) => [p.id, p]));
}

describe('solveSync: camera B stops for 5 minutes (battery)', () => {
  it('puts B2 at its exact place, not right after B1', () => {
    // A films 30 min. B films [2 min, 12 min), stops 5 min, films [17 min, 29 min).
    // B's clock is 3 min 17 s ahead; its creation_time is the clip start.
    const b1 = 2 * MIN + 1234;
    const b2 = 17 * MIN + 1234;
    const clockB = (3 * 60 + 17) * 1000;
    const res = run([
      { id: 'A', angle: 1, durationFrames: fr(30 * MIN), offsetFrames: 0, createdAtMs: T0, pcm: cut(0, 30 * MIN) },
      { id: 'B1', angle: 2, durationFrames: fr(10 * MIN), offsetFrames: 0, createdAtMs: T0 + clockB + (b1 / S) * 1000, pcm: cut(b1, 10 * MIN, { gain: 0.4, noise: 0.05, lowpass: 1500 }) },
      { id: 'B2', angle: 2, durationFrames: fr(12 * MIN), offsetFrames: fr(10 * MIN), createdAtMs: T0 + clockB + (b2 / S) * 1000, pcm: cut(b2, 12 * MIN, { gain: 0.4, noise: 0.05, lowpass: 1500 }) }
    ]);
    expect(res.get('A')!.offsetFrames).toBe(0);
    expect(res.get('B1')!.offsetFrames).toBe(fr(b1));
    expect(res.get('B2')!.offsetFrames).toBe(fr(b2));
    for (const id of ['A', 'B1', 'B2']) {
      expect(res.get(id)!.sync.source, id).toBe('son');
      expect(res.get(id)!.sync.reliability, id).toBeGreaterThan(0.9);
    }
    // The clock of B, set by B1, predicts B2 at its place (the dashed line of the panel).
    expect(Math.abs(res.get('B2')!.sync.predictedOffsetFrames! - fr(b2))).toBeLessThanOrEqual(1);
    const b2Sync = res.get('B2')!.sync;
    expect(b2Sync.candidates[0].offsetFrames).toBe(fr(b2));
    expect(b2Sync.curve!.length).toBe(200);
    expect(b2Sync.curveRange![0]).toBeLessThan(fr(b2));
    expect(b2Sync.curveRange![1]).toBeGreaterThan(fr(b2));
  }, 60000);
});

describe('solveSync: identical claps at a regular pace', () => {
  it('a partial match (some claps lined up) or a single clap heard elsewhere does not fool it', () => {
    // Faint background + the same clap burst every 1.8 s (the "multi" fixture of make-fixtures.ps1).
    const n = 40 * S;
    const scene = synthPcm({ seed: 21, lengthSamples: n, gain: 0.05 });
    const burst = synthPcm({ seed: 22, lengthSamples: 480 });
    for (let t = 2 * S; t + 480 < n; t += Math.round(1.8 * S)) {
      for (let i = 0; i < 480; i++) scene[t + i] = Math.max(-32768, Math.min(32767, scene[t + i] + burst[i] * Math.exp(-i / 60)));
    }
    // Frames: cam1 [112, 612), cam2 [149, 349) + [449, 649), cam3 [0, 500), cam4 [362, 862).
    const part = (start: number, len: number) => scene.slice(start * SPF, (start + len) * SPF);
    const res = run([
      { id: 'c1', angle: 1, durationFrames: 500, offsetFrames: 0, pcm: part(112, 500) },
      { id: 'c2a', angle: 2, durationFrames: 200, offsetFrames: 0, pcm: part(149, 200) },
      { id: 'c2b', angle: 2, durationFrames: 200, offsetFrames: 200, pcm: part(449, 200) },
      { id: 'c3', angle: 3, durationFrames: 500, offsetFrames: 0, pcm: part(0, 500) },
      { id: 'c4', angle: 4, durationFrames: 500, offsetFrames: 0, pcm: part(362, 500) }
    ]);
    const got = Object.fromEntries([...res].map(([id, p]) => [id, p.offsetFrames]));
    expect(got).toEqual({ c1: 0, c2a: 37, c2b: 337, c3: -112, c4: 250 });
    expect([...res.values()].every((p) => p.sync.source === 'son')).toBe(true);
  });
});

describe('solveSync: shooting time', () => {
  /** A repeating sound: the same 10 s over and over after a first unique minute. */
  function repetitiveScene(): Int16Array {
    const unique = synthPcm({ seed: 6, lengthSamples: MIN });
    const pattern = synthPcm({ seed: 5, lengthSamples: 10 * S });
    const out = new Int16Array(3 * MIN);
    out.set(unique, 0);
    for (let k = 0; k < 12; k++) out.set(pattern, MIN + k * 10 * S);
    return out;
  }
  const scene = repetitiveScene();
  const clockB = 100_000;
  const clips = (withTime: boolean): (SolveClip & { pcm?: Int16Array })[] => [
    { id: 'A', angle: 1, durationFrames: fr(3 * MIN), offsetFrames: 0, createdAtMs: T0, pcm: scene },
    { id: 'B1', angle: 2, durationFrames: fr(40 * S), offsetFrames: 0, ...(withTime ? { createdAtMs: T0 + clockB + 10_000 } : {}), pcm: scene.slice(10 * S, 50 * S) },
    { id: 'B2', angle: 2, durationFrames: fr(15 * S), offsetFrames: fr(40 * S), ...(withTime ? { createdAtMs: T0 + clockB + 85_000 } : {}), pcm: scene.slice(85 * S, 100 * S) }
  ];

  it('a repetitive sound gives several equal positions: the shooting time picks the right one', () => {
    const res = run(clips(true));
    expect(res.get('B1')!.offsetFrames).toBe(fr(10 * S));
    expect(res.get('B2')!.offsetFrames).toBe(fr(85 * S));
    expect(res.get('B2')!.sync.source).toBe('son');
    expect(res.get('B2')!.sync.reliability).toBeGreaterThanOrEqual(SYNC_RELIABILITY_THRESHOLD);
    expect(res.get('B2')!.sync.candidates.length).toBeGreaterThan(1); // the other repetitions
  });

  it('without the shooting time the same clip stays uncertain (not placed blindly)', () => {
    const res = run(clips(false));
    expect(res.get('B1')!.sync.source).toBe('son');
    expect(res.get('B2')!.sync.source).toBe('aucune');
    expect(res.get('B2')!.offsetFrames).toBeNull();
  });

  // A films 10 min. B: B1 [30 s, 2 min 10 s) and B2 [3 min, 5 min 30 s) with sound, B3
  // [6 min, 8 min) without sound. B's clock is 3 min 17.4 s ahead.
  const layout = { B1: [30 * S, 100 * S], B2: [3 * MIN, 150 * S], B3: [6 * MIN, 120 * S] } as const;
  const clockB2 = 197_400;
  it.each(['start', 'end'] as const)('a clip without sound is placed from its shooting time (creation_time = %s of the clip)', (hyp) => {
    const time = (id: keyof typeof layout) => {
      const [start, len] = layout[id];
      return T0 + clockB2 + ((hyp === 'start' ? start : start + len) / S) * 1000;
    };
    const res = run([
      { id: 'A', angle: 1, durationFrames: fr(10 * MIN), offsetFrames: 0, createdAtMs: T0, pcm: cut(0, 10 * MIN) },
      ...(['B1', 'B2', 'B3'] as const).map((id, i) => ({
        id,
        angle: 2,
        durationFrames: fr(layout[id][1]),
        offsetFrames: i * 1000,
        createdAtMs: time(id),
        ...(id !== 'B3' ? { pcm: cut(layout[id][0], layout[id][1], { gain: 0.7, noise: 0.03 }) } : {})
      }))
    ]);
    expect(res.get('B1')!.offsetFrames).toBe(fr(layout.B1[0]));
    expect(res.get('B2')!.offsetFrames).toBe(fr(layout.B2[0]));
    const b3 = res.get('B3')!;
    expect(b3.sync.source).toBe('heure');
    expect(b3.offsetFrames).toBe(fr(layout.B3[0]));
    expect(b3.sync.predictedOffsetFrames).toBe(fr(layout.B3[0]));
  }, 30000);

  it('without any clue a clip gets no place (the caller chains it)', () => {
    const res = run([
      { id: 'A', angle: 1, durationFrames: fr(MIN), offsetFrames: 0, pcm: cut(0, MIN) },
      { id: 'B1', angle: 2, durationFrames: fr(20 * S), offsetFrames: 0, pcm: cut(5 * S, 20 * S) },
      { id: 'B2', angle: 2, durationFrames: fr(20 * S), offsetFrames: 500 }
    ]);
    expect(res.get('B1')!.offsetFrames).toBe(fr(5 * S));
    expect(res.get('B2')!).toMatchObject({ offsetFrames: null, sync: { source: 'aucune', reliability: 0 } });
  });

  it('every clip is compared with all the clips of the other cameras (no common reference needed)', () => {
    // A [0, 40 s) and C [60 s, 100 s) never overlap; B [30 s, 70 s) overlaps both.
    const res = run([
      { id: 'A', angle: 1, durationFrames: fr(40 * S), offsetFrames: 0, pcm: cut(0, 40 * S) },
      { id: 'B', angle: 2, durationFrames: fr(40 * S) + 5, offsetFrames: 0, pcm: cut(30 * S, 40 * S + 5 * SPF) },
      { id: 'C', angle: 3, durationFrames: fr(40 * S), offsetFrames: 0, pcm: cut(60 * S, 40 * S) }
    ]);
    // B is the longest: the anchor. A and C are placed against it.
    expect(res.get('B')!.offsetFrames).toBe(0);
    expect(res.get('A')!.offsetFrames).toBe(-fr(30 * S));
    expect(res.get('C')!.offsetFrames).toBe(fr(30 * S));
  });
});
