// FFT cross-correlation core of the audio sync, plus frame helpers.
//
// SIGN CONVENTION (used everywhere: match, solve, synthPcm, store, timeline):
//   lag > 0  <=>  `other` started recording LATER than `ref`
//            <=>  other[i] ≈ ref[i + lag]
//   and then  other.offset = ref.offset + lag.

import FFT from 'fft.js';
import type { Rational } from '../types';
import { secondsToFrames } from '../time';

/**
 * Raw cross-correlation for lags k in [minK, maxK]:  out[k - minK] = Σ_i other[i] · ref[i + k]
 * (indices outside the arrays count as 0). Inputs are used as given (no mean removal).
 * One complex FFT of both signals packed as ref + i·other, zero-padded to a power of two large
 * enough to avoid circular wrap-around, then one inverse FFT.
 */
export function crossCorrelate(ref: ArrayLike<number>, other: ArrayLike<number>, minK: number, maxK: number): Float64Array {
  if (maxK < minK) return new Float64Array(0);
  const reach = Math.max(-minK, maxK, 0);
  let n = 2;
  while (n < Math.max(ref.length, other.length) + reach + 1) n *= 2;
  const { z, spec } = buffers(n);
  z.fill(0);
  for (let i = 0; i < ref.length; i++) z[2 * i] = ref[i];
  for (let i = 0; i < other.length; i++) z[2 * i + 1] = other[i];
  const fft = getFft(n);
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
  const out = new Float64Array(maxK - minK + 1);
  for (let k = minK; k <= maxK; k++) out[k - minK] = spec[2 * (k < 0 ? k + n : k)] / 4;
  return out;
}

/** Prefix sums of squares: out[i] = Σ_{j<i} x[j]². */
export function prefixEnergy(x: ArrayLike<number>): Float64Array {
  const out = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) out[i + 1] = out[i] + x[i] * x[i];
  return out;
}

// FFT instances (twiddle tables) and work buffers, cached by size: the sizes repeat a lot
// (coarse pass, fine pass, concordance windows). Only the few most recent sizes are kept.
const ffts = new Map<number, FFT>();
const work = new Map<number, { z: Float64Array; spec: Float64Array }>();
function getFft(n: number): FFT {
  let f = ffts.get(n);
  if (!f) {
    if (ffts.size >= 4) ffts.delete(ffts.keys().next().value!);
    f = new FFT(n);
    ffts.set(n, f);
  }
  return f;
}
function buffers(n: number): { z: Float64Array; spec: Float64Array } {
  let b = work.get(n);
  if (!b) {
    // Large buffers (coarse pass on hours of audio) are not kept: they would pin memory.
    b = { z: new Float64Array(2 * n), spec: new Float64Array(2 * n) };
    if (n <= 1 << 19) {
      if (work.size >= 4) work.delete(work.keys().next().value!);
      work.set(n, b);
    }
  }
  return b;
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
