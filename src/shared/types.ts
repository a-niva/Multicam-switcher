// Data model contract (PLAN.md §7). Frozen after W0: do not edit outside lot I.

export type AngleId = 1 | 2 | 3 | 4;
export type Rational = { num: number; den: number };

export interface MediaInfo {
  path: string; codec: string; isRaw: boolean;
  width: number; height: number; fps: Rational;
  durationFrames: number; startTimecode?: string; // "HH:MM:SS:FF"
  hasAudio: boolean;
}
export interface ProxyInfo {
  status: 'pending' | 'running' | 'ready' | 'error'; progress: number;
  videoPath?: string; syncPcmPath?: string; peaksPath?: string; error?: string;
  /** With status 'error': 'missing' = the source file is absent or unusable (action "Relocaliser"),
   *  'failed' = building the proxy failed (action "Réessayer"). Set by src/main/media. */
  errorKind?: 'missing' | 'failed';
}
export interface Angle {
  id: AngleId; media: MediaInfo; proxy: ProxyInfo;
  offsetFrames: number;          // start of the clip on the project timeline (may be < 0 before normalization)
  syncConfidence?: number;
}
export interface Cut { frame: number; angle: AngleId }  // sorted, first at 0, never two adjacent segments with the same angle
export interface Project {
  version: 1; name: string; fps: Rational;
  angles: Angle[]; cuts: Cut[]; syncLocked: boolean;
}

export interface TimelinePlan {                         // produced by buildTimelinePlan(), consumed by the OTIO AND by the Resolve script
  name: string; fps: Rational; durationFrames: number;
  sources: { angle: AngleId; path: string; durationFrames: number; startTimecode?: string }[];
  tracks: { kind: 'video' | 'audio'; index: number; name: string;   // V1–V4 "Cam 1..4", V5 "MONTAGE", A1–A4
            items: { angle: AngleId; srcIn: number; srcOut: number; recIn: number }[] }[];  // srcOut exclusive, relative to the clip
}

export const ANGLE_IDS: readonly AngleId[] = [1, 2, 3, 4];
