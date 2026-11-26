// TimelinePlan -> OpenTimelineIO JSON (lot B owns this file). Fallback import for Resolve
// (File > Import > Timeline), kept according to the P0 verdict (docs/DECISIONS.md, S4).
//
// OUTPUT: a JSON string, an "OTIO_SCHEMA": "Timeline.1" document named plan.name, with
// global_start_time = 01:00:00:00 at plan.fps (Resolve's default timeline start), holding one
// "Track.1" per plan track, in plan order (kind "Video" / "Audio", name = track name). Each track
// holds its items sorted by recIn, with "Gap.1" fillers before / between them (offsets, holes
// between the clips of a camera, montage parts where its camera does not film); each item is a
// "Clip.1" whose media_reference is an "ExternalReference.1" to plan.sources[item.source].
// S4 RULES (verified in Resolve 20, any other variant is refused):
//   - target_url = the plain Windows path of the source (C:\...\cam1.mov), NOT a file:/// URL;
//   - available_range = { start: source TC in frames, duration: source.durationFrames };
//   - source_range    = { start: source TC in frames + srcIn, duration: srcOut - srcIn }
//     (source TC = 0 when the file has none);
//   - import with importSourceClips: true (Resolve's default; nothing to write here).
// RationalTime values are whole frames, rate = plan.fps as a float (23.976... for 24000/1001).

import type { TimelinePlan } from '../types';
import { fpsToNumber, timecodeToFrames, timebase } from '../time';

type Json = Record<string, unknown>;

export function toOtio(plan: TimelinePlan): string {
  const rate = fpsToNumber(plan.fps);
  const rt = (value: number): Json => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value });
  const range = (start: number, duration: number): Json => ({
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: rt(start),
    duration: rt(duration)
  });

  const sourceTc = (tc?: string) => (tc ? timecodeToFrames(tc, plan.fps) : 0);

  const tracks = plan.tracks.map((track) => {
    const children: Json[] = [];
    let cursor = 0;
    for (const item of [...track.items].sort((a, b) => a.recIn - b.recIn)) {
      const src = plan.sources[item.source];
      if (!src) throw new Error(`Plan invalide : pas de clip n° ${item.source}.`);
      if (item.recIn < cursor) throw new Error(`Plan invalide : chevauchement sur ${track.name}.`);
      if (item.recIn > cursor) {
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          name: '',
          metadata: {},
          source_range: range(0, item.recIn - cursor),
          effects: [],
          markers: []
        });
      }
      const tc0 = sourceTc(src.startTimecode);
      const name = src.path.split(/[\\/]/).pop() ?? src.path;
      children.push({
        OTIO_SCHEMA: 'Clip.1',
        name,
        metadata: {},
        source_range: range(tc0 + item.srcIn, item.srcOut - item.srcIn),
        media_reference: {
          OTIO_SCHEMA: 'ExternalReference.1',
          name,
          metadata: {},
          target_url: src.path,
          available_range: range(tc0, src.durationFrames)
        },
        effects: [],
        markers: [],
        enabled: true
      });
      cursor = item.recIn + item.srcOut - item.srcIn;
    }
    return {
      OTIO_SCHEMA: 'Track.1',
      name: track.name,
      kind: track.kind === 'video' ? 'Video' : 'Audio',
      metadata: {},
      source_range: null,
      children,
      effects: [],
      markers: []
    };
  });

  const timeline = {
    OTIO_SCHEMA: 'Timeline.1',
    name: plan.name,
    metadata: {},
    global_start_time: rt(3600 * timebase(plan.fps)),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      name: 'tracks',
      metadata: {},
      source_range: null,
      children: tracks,
      effects: [],
      markers: []
    }
  };
  return JSON.stringify(timeline, null, 2);
}
