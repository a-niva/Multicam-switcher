// Pure placement of the clips of an angle (camera) on the project timeline.
// INVARIANT kept by every function: the clips of one angle are sorted by offset and never overlap.

import type { Angle, Clip, ClipSyncInfo } from '../types';
import { clipEnd, sortClips } from '../project';

/** Sync info of a clip that got no place: no audio, no usable result, or moved aside. */
export function notSynced(prev?: ClipSyncInfo): ClipSyncInfo {
  return { ...(prev ?? { candidates: [] }), source: 'aucune', reliability: 0 };
}

/** Places `clips` end to end, in the given order, the first one at `start`. */
export function chainClips(clips: Clip[], start: number): Clip[] {
  let cursor = start;
  return clips.map((c) => {
    const out = c.offsetFrames === cursor ? c : { ...c, offsetFrames: cursor };
    cursor += c.media.durationFrames;
    return out;
  });
}

/** True if the clip's place is a guess ("Incertain"): last sync found no clue for it. */
export function isUncertain(c: Clip): boolean {
  if (c.sync) return c.sync.source === 'aucune';
  return c.syncConfidence !== undefined && c.syncConfidence < 2; // projects saved before `sync`
}

/** Short label of the badge at the start of a clip, or null (never synced). */
export function syncBadge(c: Clip): string | null {
  const s = c.sync;
  if (!s) return isUncertain(c) ? 'Incertain' : null;
  if (s.source === 'son') return `Son · ${Math.round(s.reliability * 100)} %`;
  if (s.source === 'heure') return 'Heure · approx.';
  if (s.source === 'manuel') return 'Manuel';
  return 'Incertain';
}

/** The clip after a manual move: its sync source becomes 'manuel' (the rest is kept for display). */
export function markManual(c: Clip): Clip {
  if (c.sync?.source === 'manuel') return c;
  const { syncConfidence: _old, ...rest } = c;
  return { ...rest, sync: { ...(c.sync ?? { reliability: 0, candidates: [] }), source: 'manuel' } };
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

/** How firmly a clip holds its place when two clips of a camera overlap. */
function strength(c: Clip): number {
  const s = c.sync;
  if (!s) return c.syncConfidence ?? Infinity; // old projects: undefined = the reference clip
  if (s.source === 'manuel') return 3;
  if (s.source === 'son') return 2 + s.reliability;
  if (s.source === 'heure') return 1 + s.reliability;
  return s.reliability;
}

/**
 * Removes overlaps between clips of ONE angle: of two overlapping clips, the firmest one keeps
 * its place, the other one goes right after it and is marked not synced.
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
    const { syncConfidence: _old, ...rest } = loser;
    const moved: Clip = { ...rest, offsetFrames: clipEnd(winner), sync: notSynced(loser.sync) };
    list = sortClips(list.map((c) => (c.id === loser.id ? moved : c)));
  }
  return list;
}

/** Result of the sync for one clip: its new offset (null = no place found) and its sync info. */
export interface ClipSync {
  offsetFrames: number | null;
  sync: ClipSyncInfo;
}

/**
 * Applies the sync to one angle. `results` maps clip id -> result:
 *   - offsetFrames set: the clip moves there;
 *   - offsetFrames null, or no result: the clip stays at its chained place, right after the
 *     previous clip of the angle (in the current order), or right before the next one for
 *     leading clips (source 'aucune').
 * Overlaps are then resolved (resolveOverlaps).
 */
export function applyAngleSync(angle: Angle, results: Map<string, ClipSync>): Angle {
  const order = sortClips(angle.clips);
  const placed = order.map((c) => results.get(c.id)?.offsetFrames != null);
  const out: Clip[] = order.map((c, i) => {
    const r = results.get(c.id);
    const { syncConfidence: _old, ...rest } = c;
    if (placed[i]) return { ...rest, offsetFrames: r!.offsetFrames!, sync: r!.sync };
    return { ...rest, sync: r ? { ...r.sync, source: 'aucune', reliability: 0 } : notSynced(c.sync) };
  });
  const first = placed.indexOf(true);
  if (first >= 0) {
    for (let i = first + 1; i < out.length; i++) {
      if (!placed[i]) out[i] = { ...out[i], offsetFrames: clipEnd(out[i - 1]) };
    }
    for (let i = first - 1; i >= 0; i--) {
      out[i] = { ...out[i], offsetFrames: out[i + 1].offsetFrames - out[i].media.durationFrames };
    }
  }
  return { ...angle, clips: resolveOverlaps(out) };
}

/** Shifts every timeline frame stored in a sync info (after normalizing the offsets). */
export function shiftSync(s: ClipSyncInfo, shift: number): ClipSyncInfo {
  if (shift === 0) return s;
  return {
    ...s,
    candidates: s.candidates.map((c) => ({ ...c, offsetFrames: c.offsetFrames + shift })),
    ...(s.predictedOffsetFrames !== undefined ? { predictedOffsetFrames: s.predictedOffsetFrames + shift } : {}),
    ...(s.curveRange ? { curveRange: [s.curveRange[0] + shift, s.curveRange[1] + shift] as [number, number] } : {})
  };
}
