// "Smart" auto-sync helpers, clip by clip: pick the best reference clip, then rescue clips that
// correlate poorly with it by chaining through other, already well-synced clips.
//
// Lag convention (same as correlate()): lag > 0 means the clip started later than its partner.
// Lags compose along a chain: lag(W vs ref) = lag(S vs ref) + lag(W vs S).

import { SYNC_CONFIDENCE_THRESHOLD } from './correlate';

export interface PairResult {
  /** Clip whose position is measured. */
  id: string;
  /** Clip it was correlated against. */
  against: string;
  lagSamples: number;
  confidence: number;
}

export interface ResolvedSync {
  id: string;
  /** Lag relative to the reference clip. */
  lagSamples: number;
  confidence: number;
  /** Clip it was finally synced against (the reference, or a relay clip). */
  via: string;
}

/**
 * Reference = clip with the longest audio (most overlap with the others); ties go to the
 * first candidate in the given order. Returns null when no clip has audio.
 */
export function pickReference(candidates: { id: string; samples: number }[]): string | null {
  let best: { id: string; samples: number } | null = null;
  for (const c of candidates) {
    if (c.samples <= 0) continue;
    if (!best || c.samples > best.samples) best = c;
  }
  return best ? best.id : null;
}

/** Clips whose resolved confidence is below the threshold: candidates for a relay. */
export function weakClips(results: { id: string; confidence: number }[], threshold = SYNC_CONFIDENCE_THRESHOLD): string[] {
  return results.filter((r) => r.confidence < threshold).map((r) => r.id);
}

/** Clips at or above the threshold: usable as relays. */
export function strongClips(results: { id: string; confidence: number }[], threshold = SYNC_CONFIDENCE_THRESHOLD): string[] {
  return results.filter((r) => r.confidence >= threshold).map((r) => r.id);
}

/**
 * Final lag of every non-reference clip relative to `refId`.
 * `direct`: each clip against the reference. `relays`: weak clips against other clips (possibly
 * themselves relayed: chains are followed). A relay is kept only if its confidence beats the
 * current one; the chained confidence is the weakest link (min of every step).
 */
export function resolveSync(refId: string, direct: PairResult[], relays: PairResult[] = []): ResolvedSync[] {
  const best = new Map<string, ResolvedSync>();
  for (const d of direct) {
    if (d.against !== refId || d.id === refId) continue;
    best.set(d.id, { id: d.id, lagSamples: d.lagSamples, confidence: d.confidence, via: refId });
  }
  // Relax until stable: a clip improved by a relay may in turn improve the clips relayed through it.
  for (let round = 0, changed = true; changed && round <= relays.length; round++) {
    changed = false;
    for (const r of relays) {
      const cur = best.get(r.id);
      const hop = best.get(r.against);
      if (!cur || !hop || hop.via === r.id) continue;
      const confidence = Math.min(r.confidence, hop.confidence);
      if (confidence > cur.confidence) {
        best.set(r.id, { id: r.id, lagSamples: hop.lagSamples + r.lagSamples, confidence, via: r.against });
        changed = true;
      }
    }
  }
  return [...best.values()];
}
