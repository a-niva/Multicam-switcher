// Audio sync (lot B owns this file; W0 provides signatures). PLAN §6.
//
// SIGN CONVENTION (used everywhere: correlate, synthPcm, store, timeline):
//   lagSamples > 0  <=>  `other` started recording LATER than `ref`
//                   <=>  other[i] ≈ ref[i + lagSamples]
//   and then  other.offsetFrames = ref.offsetFrames + lagToFrames(lagSamples, ...).
// Offsets are expressed on the project timeline; angle 1 is the reference.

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

/**
 * Plain FFT cross-correlation (no PHAT, no coarse/fine stage) of `other` against `ref`,
 * both mono PCM at the same rate (SYNC_SAMPLE_RATE for sync.pcm files). Zero-pads to a power
 * of two >= ref.length + other.length to avoid circular wrap. Uses the `fft.js` dependency.
 * Pure and synchronous: callers run it in a Web Worker (src/renderer/workers/syncClient.ts).
 */
export function correlate(ref: Int16Array, other: Int16Array, opts?: CorrelateOptions): CorrelationResult {
  void ref;
  void other;
  void opts;
  throw new Error('TODO lot B: correlate');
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
