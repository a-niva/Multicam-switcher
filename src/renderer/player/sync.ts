// Pure playback rules (PLAN §5): project position -> clip time, video slaving, audible angle.
// No DOM here, so everything is unit-tested.

import type { Angle, AngleId, Project, Rational } from '../../shared/types';
import { seekTime } from '../../shared/time';

/** Beyond this drift (in frames) a playing video is re-seeked; below it, its rate is nudged. */
export const SEEK_THRESHOLD_FRAMES = 2;
/** playbackRate stays within 1 ± MAX_RATE_DELTA. */
export const MAX_RATE_DELTA = 0.03;
/** Drift (in frames) below which a playing video runs at exactly 1x. */
const RATE_DEADBAND_FRAMES = 0.25;
/** A paused video is re-seeked when it is further than this from its target (seconds). */
const PAUSED_TOLERANCE_S = 1e-3;

/**
 * Time to give the <video> of `angle` to show project position `position` (frames, may be
 * fractional while playing): (position - offsetFrames + 0.5) / fps. Null when the clip does
 * not cover that frame (the tile is black).
 */
export function clipTime(position: number, angle: Angle, fps: Rational): number | null {
  const local = position - angle.offsetFrames;
  if (Math.floor(local) < 0 || Math.floor(local) >= angle.media.durationFrames) return null;
  return seekTime(local, fps);
}

/** Project position (fractional frames) of the clock, `elapsedMs` after it was anchored at `anchorFrame`. */
export function clockPosition(anchorFrame: number, elapsedMs: number, fps: Rational): number {
  return anchorFrame + (elapsedMs / 1000) * (fps.num / fps.den);
}

export type SlaveAction = { kind: 'none' } | { kind: 'seek'; time: number } | { kind: 'rate'; rate: number };

/**
 * How to bring a video at `current` seconds to `target` seconds.
 * Playing: seek beyond SEEK_THRESHOLD_FRAMES of drift, else playbackRate 1 ± 3 % (proportional,
 * full correction at one frame of drift, 1x inside a small dead band).
 * Paused: exact seek whenever the video is not on its target.
 */
export function slaveAction(current: number, target: number, fps: Rational, playing: boolean): SlaveAction {
  const drift = current - target; // > 0: video ahead
  if (!playing) return Math.abs(drift) > PAUSED_TOLERANCE_S ? { kind: 'seek', time: target } : { kind: 'none' };
  const driftFrames = (drift * fps.num) / fps.den;
  if (Math.abs(driftFrames) > SEEK_THRESHOLD_FRAMES) return { kind: 'seek', time: target };
  if (Math.abs(driftFrames) <= RATE_DEADBAND_FRAMES) return { kind: 'rate', rate: 1 };
  const delta = Math.max(-MAX_RATE_DELTA, Math.min(MAX_RATE_DELTA, -driftFrames * MAX_RATE_DELTA));
  return { kind: 'rate', rate: 1 + delta };
}

/** True if the angle can be played at `frame`: proxy ready and clip covering the frame. */
export function isPlayable(angle: Angle, frame: number): boolean {
  return (
    angle.proxy.status === 'ready' &&
    !!angle.proxy.videoPath &&
    frame >= angle.offsetFrames &&
    frame < angle.offsetFrames + angle.media.durationFrames
  );
}

/** The one angle heard at `frame`: angle 1 (the reference), else the first playable angle with audio. */
export function audibleAngle(project: Project, frame: number): AngleId | null {
  const candidates = project.angles
    .filter((a) => a.media.hasAudio && isPlayable(a, frame))
    .sort((a, b) => a.id - b.id);
  return candidates[0]?.id ?? null;
}
