// Audio matching of two clips, coarse then fine (pure, synchronous: runs in the sync Web Worker).
//
// 1. Coarse: both sync.pcm (8 kHz) are reduced to a loudness envelope at ENV_RATE (100 Hz):
//    log energy of 10 ms blocks minus its 0.5 s moving average (insensitive to gain and to
//    mostly any filtering). One FFT cross-correlation over every possible lag: 1 h of audio is
//    only 360 k points. The best COARSE_CANDIDATES peaks (1 s apart) are kept.
// 2. Fine: around each coarse peak, ±FINE_HALF_WIDTH_S at 8 kHz on an excerpt of the overlap
//    (FINE_EXCERPT_S, the liveliest part), pre-emphasized so the peak is sharp. The sample-exact
//    lag, its normalized correlation, and the peak height over the spread of the other lags in
//    the window (z) give the evidence 0..1 of that candidate.
// Lags follow the convention of correlate.ts: x[i] ≈ y[i + lag], x.offset = y.offset + lag.

import { crossCorrelate, prefixEnergy } from './correlate';

export const ENV_RATE = 100;
export const COARSE_CANDIDATES = 5;
export const FINE_HALF_WIDTH_S = 1;
export const FINE_EXCERPT_S = 30;
/** Coarse peaks below this fraction of the best one are not refined. */
const COARSE_KEEP_RATIO = 0.5;
/** Two coarse peaks are at least this far apart (s). */
const COARSE_SPACING_S = 1;
/** Shortest overlap considered by the coarse pass (s), and fraction of the shorter clip. */
const MIN_OVERLAP_S = 3;
const MIN_OVERLAP_RATIO = 0.1;
/** Half-width of the main lobe excluded from the fine noise estimate (s). */
const FINE_LOBE_S = 0.025;
/** Pre-emphasis coefficient (whitens typical audio, sharpens correlation peaks). */
const PRE_EMPHASIS = 0.95;

export interface FineMatch {
  /** x.offset - y.offset, in samples. */
  lag: number;
  /** Normalized correlation at the peak (|rho|, 0..1). */
  rho: number;
  /** Peak height / RMS of the other lags of the window. */
  z: number;
  /** 0..1 evidence that x really sits there (from z). */
  evidence: number;
}

export interface CoarseMatch {
  /** Lag (in envelope samples) of scores[0]. */
  minLag: number;
  /** Envelope samples per PCM sample conversion: lag in samples = envLag * hop. */
  hop: number;
  /** Score per envelope lag: normalized correlation * sqrt(overlap). */
  scores: Float32Array;
  /** Best peaks, best first: envelope lag and score. */
  peaks: { lag: number; score: number }[];
}

/** Evidence 0..1 from a fine peak z (noise alone gives z ≈ 4.5 over a 2 s window). */
export function evidenceFromZ(z: number): number {
  return Math.min(1, Math.max(0, (z - 5) / 7));
}

/** Loudness envelope at ENV_RATE: log energy of blocks minus its 0.5 s moving average. */
export function envelope(pcm: Int16Array, sampleRate: number): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / ENV_RATE));
  const n = Math.floor(pcm.length / hop);
  const e = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    let s = 0;
    const o = t * hop;
    for (let i = 0; i < hop; i++) s += pcm[o + i] * pcm[o + i];
    e[t] = Math.log1p(Math.sqrt(s / hop));
  }
  const half = Math.round(ENV_RATE / 4);
  const pre = new Float64Array(n + 1);
  for (let t = 0; t < n; t++) pre[t + 1] = pre[t] + e[t];
  const out = new Float32Array(n);
  for (let t = 0; t < n; t++) {
    const a = Math.max(0, t - half);
    const b = Math.min(n, t + half + 1);
    out[t] = e[t] - (pre[b] - pre[a]) / (b - a);
  }
  return out;
}

/**
 * Coarse pass: envelope of x against envelope of y over every lag with enough overlap
 * (optionally limited to [minLag, maxLag] envelope samples). Null if the clips are too short.
 */
export function coarseMatch(envX: Float32Array, envY: Float32Array, hop: number, limits?: { minLag?: number; maxLag?: number }): CoarseMatch | null {
  const nx = envX.length;
  const ny = envY.length;
  if (nx === 0 || ny === 0) return null;
  const shorter = Math.min(nx, ny);
  const minOverlap = Math.min(shorter, Math.max(Math.round(MIN_OVERLAP_S * ENV_RATE), Math.ceil(shorter * MIN_OVERLAP_RATIO)));
  // x[i] ≈ y[i + k]: overlap of lag k = min(nx, ny - k) - max(0, -k).
  let minK = -(nx - minOverlap);
  let maxK = ny - minOverlap;
  if (limits?.minLag !== undefined) minK = Math.max(minK, Math.floor(limits.minLag));
  if (limits?.maxLag !== undefined) maxK = Math.min(maxK, Math.ceil(limits.maxLag));
  if (minK > maxK) return null;
  const raw = crossCorrelate(envY, envX, minK, maxK);
  const ex = prefixEnergy(envX);
  const ey = prefixEnergy(envY);
  const scores = new Float32Array(raw.length);
  for (let k = minK; k <= maxK; k++) {
    const i0 = Math.max(0, -k);
    const i1 = Math.min(nx, ny - k);
    const energy = (ex[i1] - ex[i0]) * (ey[i1 + k] - ey[i0 + k]);
    // Positive correlation only: louder in one is louder in the other.
    scores[k - minK] = energy > 0 ? Math.max(0, raw[k - minK] / Math.sqrt(energy)) * Math.sqrt(i1 - i0) : 0;
  }
  return { minLag: minK, hop, scores, peaks: topPeaks(scores, minK, COARSE_CANDIDATES, Math.round(COARSE_SPACING_S * ENV_RATE)) };
}

/** The `count` highest local maxima at least `spacing` apart (greedy), best first. */
export function topPeaks(scores: ArrayLike<number>, minLag: number, count: number, spacing: number): { lag: number; score: number }[] {
  const order: number[] = [];
  for (let j = 0; j < scores.length; j++) {
    const v = scores[j];
    if (v <= 0) continue;
    if ((j > 0 && scores[j - 1] > v) || (j + 1 < scores.length && scores[j + 1] > v)) continue;
    order.push(j);
  }
  order.sort((a, b) => scores[b] - scores[a]);
  const out: { lag: number; score: number }[] = [];
  for (const j of order) {
    if (out.length >= count) break;
    if (out.some((p) => Math.abs(p.lag - (j + minLag)) < spacing)) continue;
    out.push({ lag: j + minLag, score: scores[j] });
  }
  return out;
}

/** Start (x samples) of the `len`-long window in [a, b) where the envelope of x is the liveliest. */
function liveliest(envX: Float32Array, hop: number, a: number, b: number, len: number): number {
  if (b - a <= len) return a;
  const ea = Math.floor(a / hop);
  const eb = Math.min(envX.length, Math.floor(b / hop));
  const w = Math.max(1, Math.floor(len / hop));
  if (eb - ea <= w) return a;
  let sum = 0;
  for (let t = ea; t < ea + w; t++) sum += Math.abs(envX[t]);
  let best = sum;
  let bestT = ea;
  for (let t = ea + 1; t + w <= eb; t++) {
    sum += Math.abs(envX[t + w - 1]) - Math.abs(envX[t - 1]);
    if (sum > best) {
      best = sum;
      bestT = t;
    }
  }
  return Math.min(b - len, Math.max(a, bestT * hop));
}

function preEmphasis(src: Int16Array, from: number, to: number): Float64Array {
  const out = new Float64Array(Math.max(0, to - from));
  for (let i = from; i < to; i++) {
    const cur = i >= 0 && i < src.length ? src[i] : 0;
    const prev = i - 1 >= 0 && i - 1 < src.length ? src[i - 1] : 0;
    out[i - from] = cur - PRE_EMPHASIS * prev;
  }
  return out;
}

/**
 * Fine pass: the best lag of x against y within centerLag ± halfWidth samples, on an excerpt
 * of their overlap (the liveliest `excerpt` samples of x). Null if they barely overlap.
 */
export function fineMatch(
  x: Int16Array,
  y: Int16Array,
  envX: Float32Array,
  hop: number,
  sampleRate: number,
  centerLag: number,
  halfWidth: number = FINE_HALF_WIDTH_S * sampleRate,
  excerpt: number = FINE_EXCERPT_S * sampleRate
): FineMatch | null {
  const c = Math.round(centerLag);
  const hw = Math.max(1, Math.round(halfWidth));
  // x[i] ≈ y[i + c]: overlap in x coordinates.
  const a = Math.max(0, -c);
  const b = Math.min(x.length, y.length - c);
  if (b - a < Math.round(0.5 * sampleRate)) return null;
  const len = Math.min(Math.round(excerpt), b - a);
  const s = liveliest(envX, hop, a, b, len);
  const seg = preEmphasis(x, s, s + len);
  const yseg = preEmphasis(y, s + c - hw, s + len + c + hw);
  const raw = crossCorrelate(yseg, seg, 0, 2 * hw);
  let eSeg = 0;
  for (let i = 0; i < seg.length; i++) eSeg += seg[i] * seg[i];
  const ey = prefixEnergy(yseg);
  const rho = new Float64Array(raw.length);
  let peak = 0;
  for (let k = 0; k < raw.length; k++) {
    const e = eSeg * (ey[k + len] - ey[k]);
    rho[k] = e > 0 ? raw[k] / Math.sqrt(e) : 0;
    if (Math.abs(rho[k]) > Math.abs(rho[peak])) peak = k;
  }
  const lobe = Math.round(FINE_LOBE_S * sampleRate);
  let sq = 0;
  let count = 0;
  for (let k = 0; k < rho.length; k++) {
    if (Math.abs(k - peak) <= lobe) continue;
    sq += rho[k] * rho[k];
    count++;
  }
  const r = Math.abs(rho[peak]);
  const noise = count > 0 ? Math.sqrt(sq / count) : 0;
  const z = r <= 0 ? 0 : noise > 0 ? Math.min(1000, r / noise) : 1000;
  return { lag: c - hw + peak, rho: r, z, evidence: evidenceFromZ(z) };
}

/**
 * Holds the PCM of the clips and caches every derived result: envelopes, coarse passes (per
 * unordered pair) and fine passes. Keyed by clip id.
 */
export class AudioIndex {
  readonly sampleRate: number;
  readonly hop: number;
  private pcm = new Map<string, Int16Array>();
  private envs = new Map<string, Float32Array>();
  private coarseCache = new Map<string, CoarseMatch | null>();
  private candCache = new Map<string, FineMatch[]>();
  private fineCache = new Map<string, FineMatch | null>();
  /** Number of coarse / fine passes computed (progress, tests). */
  work = { coarse: 0, fine: 0 };

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.hop = Math.max(1, Math.round(sampleRate / ENV_RATE));
  }

  set(id: string, pcm: Int16Array): void {
    this.delete(id);
    this.pcm.set(id, pcm);
  }

  delete(id: string): void {
    this.pcm.delete(id);
    this.envs.delete(id);
    for (const cache of [this.coarseCache, this.candCache, this.fineCache] as Map<string, unknown>[]) {
      for (const k of [...cache.keys()]) if (k.split('|').slice(0, 2).includes(id)) cache.delete(k);
    }
  }

  /** True if the clip has PCM long enough to be matched (at least 1 s). */
  hasAudio(id: string): boolean {
    return (this.pcm.get(id)?.length ?? 0) >= this.sampleRate;
  }

  samples(id: string): Int16Array | undefined {
    return this.pcm.get(id);
  }

  env(id: string): Float32Array {
    let e = this.envs.get(id);
    if (!e) {
      e = envelope(this.pcm.get(id) ?? new Int16Array(0), this.sampleRate);
      this.envs.set(id, e);
    }
    return e;
  }

  /** Coarse pass of x against y (computed once per unordered pair). */
  coarse(x: string, y: string): CoarseMatch | null {
    const direct = this.coarseCache.get(`${x}|${y}`);
    if (direct !== undefined) return direct;
    const reverse = this.coarseCache.get(`${y}|${x}`);
    if (reverse !== undefined) return reverse ? flipCoarse(reverse) : null;
    const m = this.hasAudio(x) && this.hasAudio(y) ? coarseMatch(this.env(x), this.env(y), this.hop) : null;
    this.work.coarse++;
    this.coarseCache.set(`${x}|${y}`, m);
    return m;
  }

  /** Fine candidates of x against y, best evidence first (refined coarse peaks). */
  candidates(x: string, y: string): FineMatch[] {
    const key = `${x}|${y}`;
    const cached = this.candCache.get(key);
    if (cached) return cached;
    const rev = this.candCache.get(`${y}|${x}`);
    if (rev) return rev.map((c) => ({ ...c, lag: -c.lag }));
    const coarse = this.coarse(x, y);
    const out: FineMatch[] = [];
    if (coarse && coarse.peaks.length > 0) {
      const top = coarse.peaks[0].score;
      for (const p of coarse.peaks) {
        if (p.score < COARSE_KEEP_RATIO * top) continue;
        const f = this.fine(x, y, p.lag * this.hop);
        if (f && !out.some((o) => Math.abs(o.lag - f.lag) < this.hop)) out.push(f);
      }
    }
    out.sort((a, b) => b.evidence - a.evidence || b.z - a.z);
    this.candCache.set(key, out);
    return out;
  }

  /** Fine pass of x against y around `lag` (samples), ±halfWidth. Cached. */
  fine(x: string, y: string, lag: number, halfWidth = FINE_HALF_WIDTH_S * this.sampleRate): FineMatch | null {
    const key = `${x}|${y}|${Math.round(lag / this.hop)}|${Math.round(halfWidth / this.hop)}`;
    const cached = this.fineCache.get(key);
    if (cached !== undefined) return cached;
    const px = this.pcm.get(x);
    const py = this.pcm.get(y);
    const m = px && py ? fineMatch(px, py, this.env(x), this.hop, this.sampleRate, lag, halfWidth) : null;
    this.work.fine++;
    this.fineCache.set(key, m);
    return m;
  }
}

/** The coarse pass of y against x, from the one of x against y (lags negated). */
export function flipCoarse(m: CoarseMatch): CoarseMatch {
  const n = m.scores.length;
  const scores = new Float32Array(n);
  for (let j = 0; j < n; j++) scores[j] = m.scores[n - 1 - j];
  return { minLag: -(m.minLag + n - 1), hop: m.hop, scores, peaks: m.peaks.map((p) => ({ lag: -p.lag, score: p.score })) };
}
