// Project -> TimelinePlan. PLAN §7, §9, docs/DECISIONS.md ("Plusieurs clips par caméra").
// The plan is the single source of truth for the export: the OTIO and the Resolve script
// are both derived from it, never from the Project.
//
// SEMANTICS
// - Offsets are normalized first: shift = -min(clip offsetFrames); every clip starts at
//   offsetFrames + shift >= 0, the earliest at 0. ALL cut frames move by the same shift
//   (so the montage starts at `shift`; the plan's cuts are not re-normalized to 0).
// - durationFrames = max over clips of (offset + shift + media.durationFrames).
// - sources: one per clip, by angle id then timeline position; path = ORIGINAL media path
//   (never the proxy); items reference a source by its index in this list.
// - tracks, in this order, `index` is 1-based within its kind:
//     video 1..4 "Cam 1".."Cam 4"  : every clip of angle k on Vk, at its place:
//                                    { srcIn: 0, srcOut: media.durationFrames, recIn: offset + shift }
//     video 5 "MONTAGE"            : each montage segment (see edit/cuts.ts toSegments) cut along
//                                    the clips of its angle that cover it: one item per covered part
//                                    { source, srcIn: start - clipOffset, srcOut, recIn: start }.
//                                    Parts where no clip of the angle films are left as a gap.
//     audio 1..4 "Cam 1".."Cam 4"  : same items as the matching Vk, only for clips with audio.
//   Tracks for absent angles exist with no items, so V5 is always video index 5.
// - All frames are integers at plan.fps; srcIn/srcOut are relative to the clip's first frame
//   (frame 0 = first frame of the file, NOT its start timecode); srcOut is EXCLUSIVE.

import type { AngleId, PlanItem, PlanSource, Project, TimelinePlan } from '../types';
import { toSegments } from '../edit/cuts';
import { normalizeOffsets } from '../sync/correlate';
import { allClips, sortClips } from '../project';

type Track = TimelinePlan['tracks'][number];

export function buildTimelinePlan(project: Project): TimelinePlan {
  const angles = [...project.angles].sort((a, b) => a.id - b.id);
  const { shift } = normalizeOffsets(allClips({ angles }).map((c) => c.offsetFrames));

  const sources: PlanSource[] = [];
  const placed: { angle: AngleId; source: number; start: number; end: number; hasAudio: boolean }[] = [];
  for (const a of angles) {
    for (const c of sortClips(a.clips)) {
      if (c.media.durationFrames <= 0) continue;
      const start = c.offsetFrames + shift;
      placed.push({ angle: a.id, source: sources.length, start, end: start + c.media.durationFrames, hasAudio: c.media.hasAudio });
      sources.push({
        id: c.id,
        angle: a.id,
        path: c.media.path,
        durationFrames: c.media.durationFrames,
        ...(c.media.startTimecode ? { startTimecode: c.media.startTimecode } : {})
      });
    }
  }
  const durationFrames = placed.reduce((m, p) => Math.max(m, p.end), 0);

  const camItems = (id: AngleId, audio = false): PlanItem[] =>
    placed
      .filter((p) => p.angle === id && (!audio || p.hasAudio))
      .map((p) => ({ source: p.source, srcIn: 0, srcOut: p.end - p.start, recIn: p.start }));

  const montage: PlanItem[] = [];
  // All cuts move, including the first: the montage starts at `shift` (nothing before).
  const shiftedCuts = project.cuts.map((c) => ({ ...c, frame: c.frame + shift }));
  for (const seg of toSegments(shiftedCuts, durationFrames)) {
    for (const p of placed) {
      if (p.angle !== seg.angle) continue;
      const start = Math.max(seg.start, p.start);
      const end = Math.min(seg.end, p.end);
      if (end <= start) continue;
      montage.push({ source: p.source, srcIn: start - p.start, srcOut: end - p.start, recIn: start });
    }
  }

  const ids: AngleId[] = [1, 2, 3, 4];
  const tracks: Track[] = [
    ...ids.map((id) => ({ kind: 'video' as const, index: id, name: `Cam ${id}`, items: camItems(id) })),
    { kind: 'video', index: 5, name: 'MONTAGE', items: montage },
    ...ids.map((id) => ({ kind: 'audio' as const, index: id, name: `Cam ${id}`, items: camItems(id, true) }))
  ];

  return { name: project.name, fps: project.fps, durationFrames, sources, tracks };
}
