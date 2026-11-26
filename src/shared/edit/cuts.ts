// Pure operations on the montage (lot B owns this file; W0 provides signatures + naive bodies).
//
// Montage model: `cuts: Cut[]`. Cut i opens segment i, which runs from cuts[i].frame to
// cuts[i+1].frame (exclusive), the last one to the project end (exclusive).
// INVARIANTS (every function returns cuts that satisfy them, given valid input):
//   1. sorted by strictly increasing frame;
//   2. cuts[0].frame === 0 whenever cuts is non-empty;
//   3. consecutive cuts MAY share an angle only through an explicit split (splitAt). Every other
//      edit merges same-angle neighbours around the plan it touches (live cutting to the angle
//      already on program is a no-op);
//   4. all frames are integers.
// All functions are pure: they never mutate their arguments.
// A "segment index" is the index of the cut that opens the segment.

import type { Angle, AngleId, Cut, Project } from '../types';

export interface Segment {
  index: number;
  start: number; // inclusive
  end: number; // exclusive
  angle: AngleId;
}

/**
 * Restores the invariants: round, sort (stable), clamp negative frames to 0, keep the last cut
 * at any given frame, force the first cut to 0. Same-angle neighbours are kept (splits).
 * Cuts with a non-finite frame are dropped.
 */
export function normalize(cuts: Cut[]): Cut[] {
  const sorted = cuts
    .filter((c) => Number.isFinite(c.frame))
    .map((c) => ({ frame: Math.round(c.frame), angle: c.angle }))
    .sort((a, b) => a.frame - b.frame);
  const byFrame = new Map<number, AngleId>();
  for (const c of sorted) byFrame.set(Math.max(0, c.frame), c.angle);
  const out: Cut[] = [];
  let first = true;
  for (const [frame, angle] of byFrame) {
    const f = first ? 0 : frame;
    first = false;
    out.push({ frame: f, angle });
  }
  return out;
}

/**
 * Splits the segment under `frame` in two, both sides keeping its angle ("Couper").
 * No-op (same reference) on frame <= 0, on an existing cut, on empty cuts or a non-finite frame.
 */
export function splitAt(cuts: Cut[], frame: number): Cut[] {
  if (!Number.isFinite(frame) || cuts.length === 0) return cuts;
  const f = Math.round(frame);
  if (f <= 0 || cuts.some((c) => c.frame === f)) return cuts;
  return normalize([...cuts, { frame: f, angle: angleAt(cuts, f)! }]);
}

/** Index of the segment containing `frame` (frames before 0 map to segment 0), or -1 if cuts is empty. */
export function segmentIndexAt(cuts: Cut[], frame: number): number {
  let idx = -1;
  for (let i = 0; i < cuts.length && cuts[i].frame <= frame; i++) idx = i;
  return cuts.length > 0 && idx < 0 ? 0 : idx;
}

/** Angle on program at `frame`, or null if cuts is empty. */
export function angleAt(cuts: Cut[], frame: number): AngleId | null {
  const i = segmentIndexAt(cuts, frame);
  return i < 0 ? null : cuts[i].angle;
}

/**
 * Live cut: from `frame` until the next existing cut, the program shows `angle`.
 * A cut to the angle already on program at `frame` returns `cuts` unchanged (same reference).
 * With empty cuts, returns [{frame: 0, angle}]. `frame` is rounded and clamped to >= 0;
 * a non-finite frame returns `cuts` unchanged. A cut exactly on an existing cut replaces its angle.
 */
export function cutAt(cuts: Cut[], frame: number, angle: AngleId): Cut[] {
  if (!Number.isFinite(frame)) return cuts;
  if (cuts.length === 0) return [{ frame: 0, angle }];
  const f = Math.max(0, Math.round(frame));
  if (angleAt(cuts, f) === angle) return cuts;
  const out = normalize([...cuts, { frame: f, angle }]);
  return mergeAround(out, segmentIndexAt(out, f));
}

/**
 * Merges segment `i` with a neighbour of the same angle, on both sides. Edits merge only around
 * the plan they touch, so a split made elsewhere with "Couper" stays in place.
 */
function mergeAround(cuts: Cut[], i: number): Cut[] {
  const out = cuts.slice();
  if (i + 1 < out.length && out[i + 1].angle === out[i].angle) out.splice(i + 1, 1);
  if (i > 0 && i < out.length && out[i - 1].angle === out[i].angle) out.splice(i, 1);
  return out;
}

/**
 * Changes the angle of segment `index`, merging it with same-angle neighbours.
 * Same angle or invalid index: returns `cuts` unchanged (same reference).
 */
export function setSegmentAngle(cuts: Cut[], index: number, angle: AngleId): Cut[] {
  if (index < 0 || index >= cuts.length || cuts[index].angle === angle) return cuts;
  return mergeAround(cuts.map((c, i) => (i === index ? { ...c, angle } : c)), index);
}

/**
 * Deletes segment `index`: the previous segment extends over it ("fusion avec le précédent").
 * Deleting segment 0 makes the next segment start at 0. Deleting the only segment returns cuts unchanged.
 */
export function removeSegment(cuts: Cut[], index: number): Cut[] {
  if (index < 0 || index >= cuts.length || cuts.length === 1) return cuts;
  if (index === 0) return mergeAround(normalize(cuts.slice(1)), 0);
  return mergeAround(cuts.filter((_, i) => i !== index), index - 1);
}

/**
 * Moves cut `cutIndex` (the left edge of segment cutIndex) to `frame`, clamped strictly
 * between its neighbours: prev.frame + 1 <= frame <= next.frame - 1 (next = project end if last,
 * when `durationFrames` is given). Cut 0 cannot move (stays at 0). No segment ever becomes
 * empty, so no merge is needed. Unchanged / impossible moves return `cuts` (same reference).
 */
export function moveCutEdge(cuts: Cut[], cutIndex: number, frame: number, durationFrames?: number): Cut[] {
  if (cutIndex <= 0 || cutIndex >= cuts.length || !Number.isFinite(frame)) return cuts;
  const min = cuts[cutIndex - 1].frame + 1;
  const max = cutIndex + 1 < cuts.length ? cuts[cutIndex + 1].frame - 1 : (durationFrames ?? Infinity) - 1;
  if (max < min) return cuts;
  const f = Math.min(max, Math.max(min, Math.round(frame)));
  if (f === cuts[cutIndex].frame) return cuts;
  return cuts.map((c, i) => (i === cutIndex ? { ...c, frame: f } : c));
}

/** Segments for display/export; the last ends at durationFrames. Segments starting at or after the end are dropped. */
export function toSegments(cuts: Cut[], durationFrames: number): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const start = cuts[i].frame;
    const end = i + 1 < cuts.length ? cuts[i + 1].frame : durationFrames;
    if (start >= durationFrames) break;
    out.push({ index: i, start, end: Math.min(end, durationFrames), angle: cuts[i].angle });
  }
  return out;
}

/** Project timeline length: end of the last clip, offset + durationFrames (timeline starts at 0). */
export function projectDurationFrames(angles: Angle[]): number {
  return angles.reduce((m, a) => Math.max(m, a.offsetFrames + a.media.durationFrames), 0);
}

/** True if angle `id` exists and its clip covers project `frame` (offset <= frame < offset + duration). */
export function isAngleAvailable(project: Project, id: AngleId, frame: number): boolean {
  const a = project.angles.find((x) => x.id === id);
  return !!a && frame >= a.offsetFrames && frame < a.offsetFrames + a.media.durationFrames;
}
