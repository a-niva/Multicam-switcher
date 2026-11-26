// "Smart" auto-sync helpers: pick the best reference angle, then rescue angles that correlate
// poorly with it by chaining through another, already well-synced angle.
//
// Lag convention (same as correlate()): lag > 0 means the clip started later than its partner.
// Lags compose along a chain: lag(W vs ref) = lag(S vs ref) + lag(W vs S).

import type { AngleId } from '../types';
import { SYNC_CONFIDENCE_THRESHOLD } from './correlate';

export interface PairResult {
  /** Angle whose position is measured. */
  id: AngleId;
  /** Angle it was correlated against. */
  against: AngleId;
  lagSamples: number;
  confidence: number;
}

export interface ResolvedSync {
  id: AngleId;
  /** Lag relative to the reference angle. */
  lagSamples: number;
  confidence: number;
  /** Angle it was finally synced against (the reference, or a relay angle). */
  via: AngleId;
}

/**
 * Reference = angle with the longest audio (most overlap with the others), ties to the lowest id.
 * Returns null when no angle has audio.
 */
export function pickReference(candidates: { id: AngleId; samples: number }[]): AngleId | null {
  let best: { id: AngleId; samples: number } | null = null;
  for (const c of candidates) {
    if (c.samples <= 0) continue;
    if (!best || c.samples > best.samples || (c.samples === best.samples && c.id < best.id)) best = c;
  }
  return best ? best.id : null;
}

/** Angles synced to the reference below the confidence threshold: candidates for a relay. */
export function weakAngles(direct: PairResult[], threshold = SYNC_CONFIDENCE_THRESHOLD): AngleId[] {
  return direct.filter((r) => r.confidence < threshold).map((r) => r.id);
}

/** Angles synced to the reference at or above the threshold: usable as relays. */
export function strongAngles(direct: PairResult[], threshold = SYNC_CONFIDENCE_THRESHOLD): AngleId[] {
  return direct.filter((r) => r.confidence >= threshold).map((r) => r.id);
}

/**
 * Final lag of every non-reference angle relative to `refId`.
 * `direct`: each angle against the reference. `relays`: weak angles against strong angles.
 * A relay result is kept only if its confidence beats the direct one; the chained confidence is
 * the weakest link (min of both steps).
 */
export function resolveSync(refId: AngleId, direct: PairResult[], relays: PairResult[] = []): ResolvedSync[] {
  const toRef = new Map(direct.filter((r) => r.against === refId).map((r) => [r.id, r]));
  return [...toRef.values()].map((d) => {
    let best: ResolvedSync = { id: d.id, lagSamples: d.lagSamples, confidence: d.confidence, via: refId };
    for (const r of relays) {
      if (r.id !== d.id) continue;
      const hop = toRef.get(r.against);
      if (!hop) continue;
      const confidence = Math.min(r.confidence, hop.confidence);
      if (confidence > best.confidence) {
        best = { id: d.id, lagSamples: hop.lagSamples + r.lagSamples, confidence, via: r.against };
      }
    }
    return best;
  });
}
