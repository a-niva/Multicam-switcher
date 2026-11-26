// TimelinePlan -> OpenTimelineIO JSON (lot B owns this file). Fallback import for Resolve
// (File > Import > Timeline), kept or dropped according to the P0 verdict in docs/DECISIONS.md.
//
// EXPECTED OUTPUT: a string containing an "OTIO_SCHEMA": "Timeline.1" document named plan.name,
// global_start_time 0 at plan.fps, with one "Track.1" per plan track, in plan order
// (kind "Video" / "Audio", name = track name). Each track holds its items sorted by recIn,
// with "Gap.1" fillers between them; each item is a "Clip.1" whose source_range is
// { start_time: srcIn, duration: srcOut - srcIn } (RationalTime, rate = plan.fps as a float)
// and whose media_reference is an "ExternalReference.1" with target_url = file URL of the
// source path of item.angle, available_range = { 0, source.durationFrames }.
// All values are whole frames; srcOut is exclusive (duration = srcOut - srcIn).

import type { TimelinePlan } from '../types';

export function toOtio(plan: TimelinePlan): string {
  void plan;
  throw new Error('TODO lot B: toOtio');
}
