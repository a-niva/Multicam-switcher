// Global placement of every clip (pure; runs in the sync Web Worker with an AudioIndex).
//
// Positions are in samples on a common timeline where the anchor clip (longest sound) starts at
// 0. Greedy, most reliable first:
//   1. every clip not placed yet is compared by sound with EVERY clip already placed by sound on
//      another camera (fine candidates, match.ts). Candidates from several partners that agree
//      (within 2 frames) add up. If the camera of the clip already has a clip placed by sound and
//      the clip has a shooting time (creation_time), the clock of that camera predicts where the
//      clip should be: a Gaussian prior (TIME_SIGMA_S) weighs the candidates, and the fine search
//      is also run around the prediction. A position overlapping a placed clip of the same camera
//      is nearly ruled out.
//   2. the clip with the best reliability is placed, if it reaches SYNC_RELIABILITY_THRESHOLD;
//      repeat until no clip reaches it.
//   3. clips left with a shooting time and a known camera clock are placed from the time
//      (source 'heure'), if that place is free on their camera; the others get no place here
//      (source 'aucune': the caller chains them after the previous clip of their camera).
// Camera clock: creation_time is the start of the clip on some cameras and its end on others.
// Both are tried; once two clips of a camera are placed by sound, the hypothesis that fits them
// is kept for that camera (and, failing better, for cameras that cannot tell).

import type { ClipSyncInfo, Rational } from '../types';
import type { CoarseMatch, FineMatch } from './match';

/** Minimum reliability for a placement by sound. */
export const SYNC_RELIABILITY_THRESHOLD = 0.5;
/** Tolerance of the shooting-time prior (standard deviation, seconds). */
export const TIME_SIGMA_S = 3;
/** Reliability given to a placement from the shooting time alone. */
export const TIME_RELIABILITY = 0.3;
/** Points of the stored concordance curve. */
export const CURVE_POINTS = 200;

export interface SolveClip {
  id: string;
  /** Camera. */
  angle: number;
  durationFrames: number;
  /** Current timeline position (the anchor keeps it). */
  offsetFrames: number;
  /** creation_time, ms since epoch. */
  createdAtMs?: number;
}

export interface SolveRequest {
  fps: Rational;
  sampleRate: number;
  clips: SolveClip[];
}

export interface SolvePlacement {
  id: string;
  /** New timeline position, or null: no clue, the caller chains the clip. */
  offsetFrames: number | null;
  sync: ClipSyncInfo;
}

/** What the solver needs from the audio (AudioIndex implements it). */
export interface Matcher {
  hasAudio(id: string): boolean;
  coarse(x: string, y: string): CoarseMatch | null;
  candidates(x: string, y: string): FineMatch[];
  fine(x: string, y: string, lag: number, halfWidth?: number): FineMatch | null;
}

type Hypothesis = 'start' | 'end';

interface Cluster {
  pos: number;
  evidence: number;
  z: number;
  partner: string;
  score: number;
  prior?: number;
}

interface Evaluation {
  id: string;
  reliability: number;
  z: number;
  pos: number;
  partner: string;
  clusters: Cluster[];
  predicted: number[];
}

export function solveSync(req: SolveRequest, m: Matcher, onProgress?: (p: number) => void): SolvePlacement[] {
  const { fps, sampleRate: sr } = req;
  const spf = (sr * fps.den) / fps.num; // samples per frame
  const sigma = TIME_SIGMA_S * sr;
  const clusterTol = 2 * spf;
  const clips = new Map(req.clips.map((c) => [c.id, c]));
  const dur = (id: string) => clips.get(id)!.durationFrames * spf;
  const t0 = Math.min(...req.clips.map((c) => c.createdAtMs ?? Infinity));
  const timeOf = (id: string): number | undefined => {
    const ms = clips.get(id)!.createdAtMs;
    return ms === undefined || !Number.isFinite(t0) ? undefined : ((ms - t0) / 1000) * sr;
  };

  const audio = req.clips.filter((c) => m.hasAudio(c.id));
  let anchor: SolveClip | null = null;
  for (const c of audio) if (!anchor || c.durationFrames > anchor.durationFrames) anchor = c;

  /** Sound-placed clips (the anchor included): position in samples. */
  const pos = new Map<string, number>();
  /** Clips placed from their shooting time. */
  const timePos = new Map<string, number>();
  const info = new Map<string, Evaluation>();

  // ---- camera clocks ------------------------------------------------------------------
  const clockSamples = (angle: number, exclude: string) =>
    [...pos.keys()]
      .filter((id) => id !== exclude && clips.get(id)!.angle === angle && timeOf(id) !== undefined)
      .map((id) => ({ id, pos: pos.get(id)!, t: timeOf(id)!, d: dur(id) }));

  const spread = (v: number[]) => (v.length < 2 ? 0 : Math.max(...v) - Math.min(...v));
  /** Hypothesis that fits the sound-placed clips of a camera, if they can tell. */
  const cameraHypothesis = (angle: number): Hypothesis | null => {
    const s = clockSamples(angle, '');
    if (s.length < 2) return null;
    const ks = spread(s.map((x) => x.pos - x.t));
    const ke = spread(s.map((x) => x.pos + x.d - x.t));
    const tol = 2 * sr;
    if (ks <= tol && ke > tol) return 'start';
    if (ke <= tol && ks > tol) return 'end';
    return null;
  };
  const globalHypothesis = (): Hypothesis => {
    let start = 0;
    let end = 0;
    for (const a of new Set(req.clips.map((c) => c.angle))) {
      const h = cameraHypothesis(a);
      if (h === 'start') start++;
      if (h === 'end') end++;
    }
    return end > start ? 'end' : 'start';
  };
  /** Predicted positions of a clip from its camera clock (one per plausible hypothesis). */
  const predict = (id: string, forced?: Hypothesis): { pos: number; hyp: Hypothesis }[] => {
    const c = clips.get(id)!;
    const t = timeOf(id);
    if (t === undefined) return [];
    const s = clockSamples(c.angle, id);
    if (s.length === 0) return [];
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const kStart = mean(s.map((x) => x.pos - x.t));
    const kEnd = mean(s.map((x) => x.pos + x.d - x.t));
    const out = { start: t + kStart, end: t - dur(id) + kEnd };
    const hyp = forced ?? cameraHypothesis(c.angle);
    if (hyp) return [{ pos: out[hyp], hyp }];
    if (Math.abs(out.start - out.end) <= spf) return [{ pos: out.start, hyp: 'start' }];
    return [
      { pos: out.start, hyp: 'start' },
      { pos: out.end, hyp: 'end' }
    ];
  };

  /** Overlap (samples) of clip `id` at `p` with the placed clips of its camera. */
  const sameCameraOverlap = (id: string, p: number): number => {
    const angle = clips.get(id)!.angle;
    let worst = 0;
    for (const [other, q] of [...pos, ...timePos]) {
      if (other === id || clips.get(other)!.angle !== angle) continue;
      worst = Math.max(worst, Math.min(p + dur(id), q + dur(other)) - Math.max(p, q));
    }
    return worst;
  };

  // ---- evaluation of one clip against the sound-placed clips -----------------------------
  const evaluate = (id: string): Evaluation | null => {
    const angle = clips.get(id)!.angle;
    const partners = [...pos.keys()].filter((y) => y !== id && clips.get(y)!.angle !== angle);
    const predicted = predict(id).map((p) => p.pos);
    const entries: { pos: number; e: number; z: number; rho: number; partner: string }[] = [];
    for (const y of partners) {
      const py = pos.get(y)!;
      const cands = m.candidates(id, y);
      for (const c of cands) entries.push({ pos: py + c.lag, e: c.evidence, z: c.z, rho: c.rho, partner: y });
      for (const p of predicted) {
        if (cands.some((c) => Math.abs(py + c.lag - p) <= 3 * sigma)) continue;
        const overlap = Math.min(p + dur(id), py + dur(y)) - Math.max(p, py);
        if (overlap < sr) continue;
        const f = m.fine(id, y, p - py, 3 * sigma + sr);
        if (f) entries.push({ pos: py + f.lag, e: f.evidence, z: f.z, rho: f.rho, partner: y });
      }
    }
    if (entries.length === 0) return null;
    // Evidence saturates on clean sound: a position where only part of the sound lines up (two
    // claps out of three, a single clap heard by a clip that does not really overlap). Each
    // position is also weighed by its correlation relative to the best one found for this clip.
    const bestRho = Math.max(...entries.map((en) => en.rho));
    const relRho = (en: (typeof entries)[number]) => (bestRho > 0 ? en.rho / bestRho : 0);
    entries.sort((a, b) => b.e * relRho(b) - a.e * relRho(a) || b.z - a.z);
    // Entries agreeing within 2 frames form one position; evidence from different partners adds
    // up (1 - Π(1 - e), the best entry of each partner only).
    const clusters: (Cluster & { miss: number; seen: Set<string>; strength: number })[] = [];
    for (const en of entries) {
      const cl = clusters.find((c) => Math.abs(c.pos - en.pos) <= clusterTol);
      if (!cl) {
        clusters.push({ pos: en.pos, evidence: 0, z: en.z, partner: en.partner, score: 0, miss: 1 - en.e, seen: new Set([en.partner]), strength: relRho(en) });
      } else if (!cl.seen.has(en.partner)) {
        cl.seen.add(en.partner);
        cl.miss *= 1 - en.e;
        cl.z = Math.max(cl.z, en.z);
        cl.strength = Math.max(cl.strength, relRho(en));
      }
    }
    for (const cl of clusters) {
      cl.evidence = 1 - cl.miss;
      let s = cl.evidence * cl.strength;
      if (predicted.length > 0) {
        cl.prior = Math.max(...predicted.map((p) => Math.exp(-0.5 * ((cl.pos - p) / sigma) ** 2)));
        s *= 0.6 + 0.4 * cl.prior;
      }
      if (sameCameraOverlap(id, cl.pos) > spf) s *= 0.1;
      cl.score = s;
    }
    clusters.sort((a, b) => b.score - a.score || b.z - a.z);
    const [c1, c2] = clusters;
    const uniq = c2 && c1.score > 0 ? 1 - c2.score / c1.score : 1;
    let reliability = c1.score * (0.4 + 0.6 * uniq);
    if (c1.prior !== undefined && c1.prior > 0.5) reliability += (1 - reliability) * 0.3 * c1.prior;
    return { id, reliability: Math.min(1, reliability), z: c1.z, pos: c1.pos, partner: c1.partner, clusters, predicted };
  };

  // ---- 1-2. greedy placement by sound -----------------------------------------------------
  if (anchor) pos.set(anchor.id, 0);
  const todo = new Set(audio.filter((c) => c !== anchor).map((c) => c.id));
  const total = Math.max(1, todo.size);
  while (todo.size > 0) {
    let best: Evaluation | null = null;
    for (const id of todo) {
      const ev = evaluate(id);
      if (ev) info.set(id, ev);
      // Reliabilities saturate near 1 on clean sound: within 0.02, the sharper peak goes first.
      if (ev && (!best || ev.reliability > best.reliability + 0.02 || (ev.reliability > best.reliability - 0.02 && ev.z > best.z))) best = ev;
    }
    if (!best || best.reliability < SYNC_RELIABILITY_THRESHOLD) break;
    pos.set(best.id, best.pos);
    todo.delete(best.id);
    onProgress?.(1 - todo.size / total);
  }

  // Final evaluation of every sound-placed clip against all the others (anchor included).
  for (const id of [...pos.keys()]) {
    const placedAt = pos.get(id)!;
    pos.delete(id);
    const ev = evaluate(id);
    pos.set(id, placedAt);
    const before = info.get(id);
    if (ev && (Math.abs(ev.pos - placedAt) <= clusterTol || !before)) info.set(id, { ...ev, pos: placedAt });
    else if (before) info.set(id, { ...before, pos: placedAt });
  }

  // ---- 3. placement from the shooting time ------------------------------------------------
  const timeHyp = globalHypothesis();
  const timeOrder = req.clips
    .filter((c) => !pos.has(c.id) && timeOf(c.id) !== undefined)
    .sort((a, b) => timeOf(a.id)! - timeOf(b.id)!);
  for (const c of timeOrder) {
    let preds = predict(c.id);
    if (preds.length > 1) {
      const pref = predict(c.id, timeHyp);
      preds = [...pref, ...preds.filter((p) => p.hyp !== timeHyp)];
    }
    const free = preds.find((p) => sameCameraOverlap(c.id, p.pos) <= sr);
    if (free) timePos.set(c.id, free.pos);
  }

  // ---- output --------------------------------------------------------------------------
  const base = anchor?.offsetFrames ?? 0;
  const toFrame = (p: number) => base + Math.round(p / spf);
  const out: SolvePlacement[] = [];
  for (const c of req.clips) {
    const ev = info.get(c.id);
    const soundPos = pos.get(c.id);
    const tPos = timePos.get(c.id);
    const predicted = ev?.predicted.length ? ev.predicted : predict(c.id).map((p) => p.pos);
    const sync: ClipSyncInfo = { source: 'aucune', reliability: 0, candidates: [] };
    let offsetFrames: number | null = null;
    // The anchor counts as placed by sound only if at least one clip was matched to the group.
    if (soundPos !== undefined && (c.id !== anchor?.id || pos.size > 1)) {
      sync.source = 'son';
      sync.reliability = round3(ev?.reliability ?? 0);
      offsetFrames = toFrame(soundPos);
    } else if (tPos !== undefined) {
      sync.source = 'heure';
      sync.reliability = TIME_RELIABILITY;
      offsetFrames = toFrame(tPos);
    } else if (c.id === anchor?.id) {
      offsetFrames = c.offsetFrames; // alone: stays where it is
    }
    if (ev) {
      sync.candidates = ev.clusters
        .filter((cl, i) => i === 0 || cl.score >= 0.05)
        .slice(0, 3)
        .map((cl) => ({ offsetFrames: toFrame(cl.pos), score: round3(cl.score) }));
      const curve = curveFor(c.id, ev, m, pos.get(ev.partner) ?? 0, sr, spf);
      if (curve) {
        sync.curve = curve.values;
        sync.curveRange = [toFrame(curve.from), toFrame(curve.to)];
      }
    }
    if (predicted.length > 0) {
      const at = soundPos ?? tPos ?? ev?.pos ?? predicted[0];
      const nearest = predicted.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
      sync.predictedOffsetFrames = toFrame(nearest);
    }
    out.push({ id: c.id, offsetFrames, sync });
  }
  onProgress?.(1);
  return out;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Concordance curve of a clip against its best partner, from the coarse pass: position of the
 * clip start (samples) -> score, max-pooled into CURVE_POINTS bins over a range covering the
 * best candidates and the predicted position (at least ±10 s around the best), scaled to 0..1.
 */
function curveFor(id: string, ev: Evaluation, m: Matcher, partnerPos: number, sr: number, spf: number): { from: number; to: number; values: number[] } | null {
  const coarse = m.coarse(id, ev.partner);
  if (!coarse || coarse.scores.length === 0) return null;
  const toPos = (j: number) => partnerPos + (coarse.minLag + j) * coarse.hop;
  const lo0 = toPos(0);
  const hi0 = toPos(coarse.scores.length - 1);
  const marks = [ev.pos, ...ev.clusters.slice(0, 3).map((c) => c.pos), ...ev.predicted];
  const a = Math.min(...marks);
  const b = Math.max(...marks);
  const margin = Math.max(10 * sr, 0.1 * (b - a));
  const from = Math.max(lo0, a - margin);
  const to = Math.min(hi0, b + margin);
  if (to - from < spf) return null;
  let max = 0;
  for (const v of coarse.scores) max = Math.max(max, v);
  if (max <= 0) return null;
  const values: number[] = [];
  for (let k = 0; k < CURVE_POINTS; k++) {
    const p0 = from + ((to - from) * k) / CURVE_POINTS;
    const p1 = from + ((to - from) * (k + 1)) / CURVE_POINTS;
    const j0 = Math.max(0, Math.floor((p0 - partnerPos) / coarse.hop - coarse.minLag));
    const j1 = Math.min(coarse.scores.length - 1, Math.max(j0, Math.ceil((p1 - partnerPos) / coarse.hop - coarse.minLag)));
    let v = 0;
    for (let j = j0; j <= j1; j++) v = Math.max(v, coarse.scores[j]);
    values.push(round3(v / max));
  }
  return { from, to, values };
}
