// Audio sync (lot B owns this file; W0 provides signatures). PLAN §6.
//
// SIGN CONVENTION (used everywhere: correlate, synthPcm, store, timeline):
//   lagSamples > 0  <=>  `other` started recording LATER than `ref`
//                   <=>  other[i] ≈ ref[i + lagSamples]
//   and then  other.offsetFrames = ref.offsetFrames + lagToFrames(lagSamples, ...).
// Offsets are expressed on the project timeline; angle 1 is the reference.

import FFT from 'fft.js';
import type { Rational } from '../types';
import { secondsToFrames } from '../time';

/** Below this confidence (peak / second peak) the track shows "synchro incertaine". */
export const SYNC_CONFIDENCE_THRESHOLD = 2;

export interface CorrelationResult {
  /** See the sign convention above. Integer samples. */
  lagSamples: number;
  /** Main correlation peak / second highest peak (outside the main lobe). >= 1. */
  confidence: number;
}

export interface CorrelateOptions {
  /** Search lags in [-maxLagSamples, +maxLagSamples]. Default: any lag the overlap allows. */
  maxLagSamples?: number;
}

/** Half-width of the main correlation lobe excluded from the second-peak search (50 ms at 8 kHz). */
const MAIN_LOBE_SAMPLES = 400;
/** Lags whose overlap is below this fraction of the shorter clip are not considered. */
const MIN_OVERLAP_RATIO = 0.1;
/** Finite cap so the confidence survives JSON (project file). */
const MAX_CONFIDENCE = 1000;

/**
 * Plain FFT cross-correlation (no PHAT, no coarse/fine stage) of `other` against `ref`,
 * both mono PCM at the same rate (SYNC_SAMPLE_RATE for sync.pcm files). Zero-pads to a power
 * of two >= max(length) + max |lag| (>= ref.length + other.length by default) to avoid circular
 * wrap. Uses the `fft.js` dependency.
 *
 * Each lag is scored by its normalized correlation coefficient (energies of the overlapping
 * parts) times sqrt(overlap length): the noise level of that score is the same at every lag,
 * so a true lag with a partial overlap still wins and peak / second peak is comparable across
 * lags. Lags whose overlap is under 10 % of the shorter clip are ignored. Throws on empty input.
 * Pure and synchronous: callers run it in a Web Worker (src/renderer/workers/syncClient.ts).
 */
export function correlate(ref: Int16Array, other: Int16Array, opts?: CorrelateOptions): CorrelationResult {
  if (ref.length === 0 || other.length === 0) throw new Error('Audio vide : synchro impossible.');
  // Lag k overlaps other[i0..i1) with ref[i0+k..i1+k); keep lags with a large enough overlap.
  const minOverlap = Math.max(1, Math.ceil(Math.min(ref.length, other.length) * MIN_OVERLAP_RATIO));
  const maxLag = Math.max(0, Math.floor(opts?.maxLagSamples ?? Infinity));
  const minK = Math.max(-(other.length - minOverlap), -maxLag);
  const maxK = Math.min(ref.length - minOverlap, maxLag);
  if (minK > maxK) throw new Error('Pas assez de recouvrement entre les deux pistes audio.');

  // No circular wrap-around for lags in [minK, maxK] when n >= max(len) + max |lag|.
  const reach = Math.max(-minK, maxK, 0);
  let n = 2;
  while (n < Math.max(ref.length, other.length) + reach + 1) n *= 2;

  // Pack both real signals (mean removed) into one complex FFT: z = ref + i * other.
  const z = new Float64Array(2 * n);
  const meanRef = mean(ref);
  const meanOther = mean(other);
  for (let i = 0; i < ref.length; i++) z[2 * i] = ref[i] - meanRef;
  for (let i = 0; i < other.length; i++) z[2 * i + 1] = other[i] - meanOther;
  const eRef = prefixEnergy(z, 0, ref.length);
  const eOther = prefixEnergy(z, 1, other.length);
  const fft = getFft(n);
  const spec = new Float64Array(2 * n);
  fft.transform(spec, z);

  // With W = conj Z[n-k]: 2R = Z + W and 2O = (Z - W) / i. Cross spectrum conj(2O) * 2R,
  // written into z (no longer needed); the result is 4x the correlation (fixed below).
  for (let k = 0; k < n; k++) {
    const m = (n - k) % n;
    const zr = spec[2 * k], zi = spec[2 * k + 1];
    const wr = spec[2 * m], wi = -spec[2 * m + 1];
    const rr = zr + wr, ri = zi + wi;
    const or = zi - wi, oi = wr - zr;
    z[2 * k] = or * rr + oi * ri;
    z[2 * k + 1] = or * ri - oi * rr;
  }
  fft.inverseTransform(spec, z);
  // Now spec[2 * (k mod n)] / 4 = sum_i other[i] * ref[i + k].

  const scores = new Float64Array(maxK - minK + 1);
  for (let k = minK; k <= maxK; k++) {
    const i0 = Math.max(0, -k);
    const i1 = Math.min(other.length, ref.length - k);
    const energy = (eOther[i1] - eOther[i0]) * (eRef[i1 + k] - eRef[i0 + k]);
    const c = spec[2 * (k < 0 ? k + n : k)] / 4;
    scores[k - minK] = energy > 0 ? (Math.abs(c) * Math.sqrt(i1 - i0)) / Math.sqrt(energy) : 0;
  }

  let best = 0;
  for (let j = 1; j < scores.length; j++) if (scores[j] > scores[best]) best = j;
  let second = 0;
  for (let j = 0; j < scores.length; j++) {
    if (Math.abs(j - best) > MAIN_LOBE_SAMPLES && scores[j] > second) second = scores[j];
  }
  const peak = scores[best];
  const confidence = peak <= 0 ? 1 : Math.min(MAX_CONFIDENCE, Math.max(1, peak / second));
  return { lagSamples: best + minK, confidence };
}

function mean(a: Int16Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

/** Prefix sums of squares of interleaved channel `ch` (0 = re, 1 = im): out[i] = sum_{j<i} x[j]^2. */
function prefixEnergy(z: Float64Array, ch: 0 | 1, len: number): Float64Array {
  const out = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) out[i + 1] = out[i] + z[2 * i + ch] * z[2 * i + ch];
  return out;
}

// One cached instance: its twiddle table is large and the size repeats across angles.
let cachedFft: FFT | null = null;
function getFft(n: number): FFT {
  if (!cachedFft || cachedFft.size !== n) cachedFft = new FFT(n);
  return cachedFft;
}

/** Nearest whole frame for a lag in samples. */
export function lagToFrames(lagSamples: number, sampleRate: number, fps: Rational): number {
  return secondsToFrames(lagSamples / sampleRate, fps);
}

/**
 * Shifts offsets so the earliest clip starts at frame 0.
 * Returns the new offsets (same order) and the shift applied (= -min(offsets), 0 if empty),
 * so callers can move cuts by the same amount.
 */
export function normalizeOffsets(offsets: number[]): { offsets: number[]; shift: number } {
  if (offsets.length === 0) return { offsets: [], shift: 0 };
  const shift = -Math.min(...offsets);
  return { offsets: offsets.map((o) => o + shift), shift };
}
