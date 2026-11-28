// Data model contract (PLAN.md §7). Version 2: one angle (camera) = several clips.

export type AngleId = 1 | 2 | 3 | 4;
export type Rational = { num: number; den: number };

export interface MediaInfo {
  path: string; codec: string; isRaw: boolean;
  width: number; height: number; fps: Rational;
  durationFrames: number; startTimecode?: string; // "HH:MM:SS:FF"
  hasAudio: boolean;
  /** Camera signature read by ffprobe (make/model tags, XAVC brand, encoder...), used to group files. */
  camera?: string;
  /** creation_time tag (ISO 8601), used to order the clips of a camera. */
  createdAt?: string;
}
export interface ProxyInfo {
  status: 'pending' | 'running' | 'ready' | 'error'; progress: number;
  videoPath?: string; syncPcmPath?: string; peaksPath?: string; error?: string;
  /** With status 'error': 'missing' = the source file is absent or unusable (action "Relocaliser"),
   *  'failed' = building the proxy failed (action "Réessayer"). Set by src/main/media. */
  errorKind?: 'missing' | 'failed';
}
/** One file of a camera, placed on the project timeline. */
export interface Clip {
  /** Unique in the project (never reused). */
  id: string;
  media: MediaInfo;
  proxy: ProxyInfo;
  /** Start of the clip on the project timeline (may be < 0 before normalization). */
  offsetFrames: number;
  /** Result of the last automatic sync (src/shared/sync/solve.ts). Absent = never synced. */
  sync?: ClipSyncInfo;
  /**
   * Projects saved before ClipSyncInfo: peak / second peak of the old sync (< 2 = uncertain,
   * undefined = reference). Read only (shared/edit/clips.ts); a new sync replaces it with `sync`.
   */
  syncConfidence?: number;
}
/**
 * How a clip got its place: 'son' = by the sound of the other cameras, 'heure' = from its
 * shooting time (creation_time) and its camera's clock, 'manuel' = moved by the user,
 * 'aucune' = no clue, left after the previous clip of its camera.
 */
export type SyncSource = 'son' | 'heure' | 'manuel' | 'aucune';
export interface ClipSyncInfo {
  source: SyncSource;
  /** 0..1, how sure the placement is ('son' needs SYNC_RELIABILITY_THRESHOLD). */
  reliability: number;
  /** Best positions found by sound (timeline frame of the clip start), best first, at most 3. */
  candidates: { offsetFrames: number; score: number }[];
  /** Where the shooting time puts the clip (timeline frame), when its camera clock is known. */
  predictedOffsetFrames?: number;
  /** Sound concordance (0..1, ~200 points) for clip starts spanning `curveRange`, for display. */
  curve?: number[];
  /** [first, last] clip start (timeline frames) covered by `curve`. */
  curveRange?: [number, number];
}
/** A camera: its clips sorted by offset, never overlapping. */
export interface Angle { id: AngleId; clips: Clip[] }
export interface Cut { frame: number; angle: AngleId }  // sorted, first at 0, never two adjacent segments with the same angle
export interface Project {
  version: 2; name: string; fps: Rational;
  angles: Angle[]; cuts: Cut[]; syncLocked: boolean;
}

/** One clip of the plan. `id` = Clip.id. */
export interface PlanSource { id: string; angle: AngleId; path: string; durationFrames: number; startTimecode?: string }
/** `source` = index in plan.sources; srcIn/srcOut relative to the clip's first frame, srcOut exclusive. */
export interface PlanItem { source: number; srcIn: number; srcOut: number; recIn: number }
export interface TimelinePlan {                         // produced by buildTimelinePlan(), consumed by the OTIO AND by the Resolve script
  name: string; fps: Rational; durationFrames: number;
  sources: PlanSource[];                                // one per clip, by angle then timeline position
  tracks: { kind: 'video' | 'audio'; index: number; name: string;   // V1–V4 "Cam 1..4", V5 "MONTAGE", A1–A4
            items: PlanItem[] }[];
}

export const ANGLE_IDS: readonly AngleId[] = [1, 2, 3, 4];
