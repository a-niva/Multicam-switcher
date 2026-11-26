// Project -> TimelinePlan (lot B owns this file; W0 provides a naive body). PLAN §7, §9.
// The plan is the single source of truth for the export: the OTIO and the Resolve script
// are both derived from it, never from the Project.
//
// SEMANTICS
// - Offsets are normalized first: shift = -min(offsetFrames); every clip starts at
//   offsetFrames + shift >= 0, the earliest at 0. ALL cut frames move by the same shift
//   (so the montage starts at `shift`; the plan's cuts are not re-normalized to 0).
// - durationFrames = max over angles of (offset + shift + media.durationFrames).
// - sources: one per angle, ordered by angle id; path = ORIGINAL media path (never the proxy).
// - tracks, in this order, `index` is 1-based within its kind:
//     video 1..4 "Cam 1".."Cam 4"  : one item per angle present (angle k on Vk):
//                                    { srcIn: 0, srcOut: media.durationFrames, recIn: offset + shift }
//     video 5 "MONTAGE"            : one item per montage segment (see edit/cuts.ts toSegments)
//                                    { angle, srcIn: seg.start - offset, srcOut: srcIn + length,
//                                      recIn: seg.start + shift }  (offset = un-normalized angle offset)
//                                    Segment parts where the angle's clip is out of range are trimmed
//                                    (left as a gap), never extended past the clip.
//     audio 1..4 "Cam 1".."Cam 4"  : same items as the matching Vk, only for clips with audio.
//   Tracks for absent angles exist with no items, so V5 is always video index 5.
// - All frames are integers at plan.fps; srcIn/srcOut are relative to the clip's first frame
//   (frame 0 = first frame of the file, NOT its start timecode); srcOut is EXCLUSIVE.

import type { AngleId, Project, TimelinePlan } from '../types';
import { projectDurationFrames, toSegments } from '../edit/cuts';
import { normalizeOffsets } from '../sync/correlate';

type Track = TimelinePlan['tracks'][number];
type Item = Track['items'][number];

export function buildTimelinePlan(project: Project): TimelinePlan {
  const angles = [...project.angles].sort((a, b) => a.id - b.id);
  const { shift } = normalizeOffsets(angles.map((a) => a.offsetFrames));
  const shifted = angles.map((a) => ({ ...a, offsetFrames: a.offsetFrames + shift }));
  const durationFrames = projectDurationFrames(shifted);

  const camItems = (id: AngleId, audio = false): Item[] =>
    shifted
      .filter((a) => a.id === id && a.media.durationFrames > 0 && (!audio || a.media.hasAudio))
      .map((a) => ({ angle: a.id, srcIn: 0, srcOut: a.media.durationFrames, recIn: a.offsetFrames }));

  const montage: Item[] = [];
  // All cuts move, including the first: the montage starts at `shift` (nothing before).
  const shiftedCuts = project.cuts.map((c) => ({ ...c, frame: c.frame + shift }));
  for (const seg of toSegments(shiftedCuts, durationFrames)) {
    const a = shifted.find((x) => x.id === seg.angle);
    if (!a) continue;
    const start = Math.max(seg.start, a.offsetFrames);
    const end = Math.min(seg.end, a.offsetFrames + a.media.durationFrames);
    if (end <= start) continue;
    montage.push({ angle: a.id, srcIn: start - a.offsetFrames, srcOut: end - a.offsetFrames, recIn: start });
  }

  const ids: AngleId[] = [1, 2, 3, 4];
  const tracks: Track[] = [
    ...ids.map((id) => ({ kind: 'video' as const, index: id, name: `Cam ${id}`, items: camItems(id) })),
    { kind: 'video', index: 5, name: 'MONTAGE', items: montage },
    ...ids.map((id) => ({ kind: 'audio' as const, index: id, name: `Cam ${id}`, items: camItems(id, true) }))
  ];

  return {
    name: project.name,
    fps: project.fps,
    durationFrames,
    sources: angles.map((a) => ({
      angle: a.id,
      path: a.media.path,
      durationFrames: a.media.durationFrames,
      ...(a.media.startTimecode ? { startTimecode: a.media.startTimecode } : {})
    })),
    tracks
  };
}
