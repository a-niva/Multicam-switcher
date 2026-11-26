// Pure placement of the clips of an angle (camera) on the project timeline.
// INVARIANT kept by every function: the clips of one angle are sorted by offset and never overlap.

import type { Angle, Clip } from '../types';
import { clipEnd, sortClips } from '../project';
import { SYNC_CONFIDENCE_THRESHOLD } from '../sync/correlate';

/** Confidence given to a clip that could not be synced (no audio, no usable result, moved aside). */
export const NOT_SYNCED = 1;

/** Places `clips` end to end, in the given order, the first one at `start`. */
export function chainClips(clips: Clip[], start: number): Clip[] {
  let cursor = start;
  return clips.map((c) => {
    const out = c.offsetFrames === cursor ? c : { ...c, offsetFrames: cursor };
    cursor += c.media.durationFrames;
    return out;
  });
}

/** True if the clip shows "synchro incertaine". */
export function isUncertain(c: Clip): boolean {
  return c.syncConfidence !== undefined && c.syncConfidence < SYNC_CONFIDENCE_THRESHOLD;
}

/**
 * Offset `wanted` for clip `clipId` of `angle`, clamped so it stays between its neighbours
 * (no overlap, order kept). Returns the current offset if the clip is not in the angle.
 */
export function clampClipOffset(angle: Angle, clipId: string, wanted: number): number {
  const i = angle.clips.findIndex((c) => c.id === clipId);
  if (i < 0) return wanted;
  const c = angle.clips[i];
  const min = i > 0 ? clipEnd(angle.clips[i - 1]) : -Infinity;
  const max = i + 1 < angle.clips.length ? angle.clips[i + 1].offsetFrames - c.media.durationFrames : Infinity;
  if (max < min) return c.offsetFrames;
  return Math.min(max, Math.max(min, Math.round(wanted)));
}

const strength = (c: Clip) => c.syncConfidence ?? Infinity; // undefined = the reference clip

/**
 * Removes overlaps between clips of ONE angle: of two overlapping clips, the one with the best
 * confidence keeps its place, the other one goes right after it and is marked not synced.
 * Returns the clips sorted by offset.
 */
export function resolveOverlaps(clips: Clip[]): Clip[] {
  let list = sortClips(clips);
  for (let guard = 0; guard < clips.length * clips.length + 1; guard++) {
    const i = list.findIndex((c, k) => k > 0 && c.offsetFrames < clipEnd(list[k - 1]));
    if (i < 0) return list;
    const a = list[i - 1];
    const b = list[i];
    const [winner, loser] = strength(a) >= strength(b) ? [a, b] : [b, a];
    const moved: Clip = { ...loser, offsetFrames: clipEnd(winner), syncConfidence: Math.min(strength(loser), NOT_SYNCED) };
    list = sortClips(list.map((c) => (c.id === loser.id ? moved : c)));
  }
  return list;
}

/** Result of the audio sync for one clip: its new offset, or null if it could not be synced. */
export type ClipSync = { offsetFrames: number; confidence?: number } | null;

/**
 * Applies the auto-sync to one angle. `results` maps clip id -> result:
 *   - { offsetFrames, confidence >= threshold or undefined (reference) }: the clip moves there;
 *   - { offsetFrames, confidence < threshold } or null or absent: the clip is not synced. It stays
 *     at its chained place: right after the previous clip of the angle (in the current order), or
 *     right before the next one for leading clips. Marked with its low confidence (or NOT_SYNCED).
 * Overlaps are then resolved (resolveOverlaps).
 */
export function applyAngleSync(angle: Angle, results: Map<string, ClipSync>): Angle {
  const order = sortClips(angle.clips);
  const synced = order.map((c) => {
    const r = results.get(c.id);
    return !!r && (r.confidence === undefined || r.confidence >= SYNC_CONFIDENCE_THRESHOLD);
  });
  const out: Clip[] = order.map((c, i) => {
    const r = results.get(c.id);
    if (synced[i]) {
      const { syncConfidence: _old, ...rest } = c;
      return { ...rest, offsetFrames: r!.offsetFrames, ...(r!.confidence !== undefined ? { syncConfidence: r!.confidence } : {}) };
    }
    return { ...c, syncConfidence: r?.confidence ?? NOT_SYNCED };
  });
  const first = synced.indexOf(true);
  if (first >= 0) {
    for (let i = first + 1; i < out.length; i++) {
      if (!synced[i]) out[i] = { ...out[i], offsetFrames: clipEnd(out[i - 1]) };
    }
    for (let i = first - 1; i >= 0; i--) {
      out[i] = { ...out[i], offsetFrames: out[i + 1].offsetFrames - out[i].media.durationFrames };
    }
  }
  return { ...angle, clips: resolveOverlaps(out) };
}
