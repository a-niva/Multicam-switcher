// The ONLY place where frames, seconds and timecodes are converted (PLAN.md §5).
// Everything in the app is an integer frame count at the project's rational fps.
// Frozen after W0.

import type { Rational } from './types';

/** Tolerance used when flooring a time to a frame index (absorbs float noise). */
const EPS = 1e-6;

/** fps as a float (e.g. 24000/1001 -> 23.976...). For display / rate math only. */
export function fpsToNumber(fps: Rational): number {
  return fps.num / fps.den;
}

/** Integer timecode base: 25 -> 25, 24000/1001 -> 24, 30000/1001 -> 30. */
export function timebase(fps: Rational): number {
  return Math.round(fps.num / fps.den);
}

/** Same rate? 24000/1001 equals 48000/2002. */
export function rationalEquals(a: Rational, b: Rational): boolean {
  return a.num * b.den === b.num * a.den;
}

/** Parses "24000/1001", "25/1" or "25" (ffprobe r_frame_rate style). Throws on garbage or zero. */
export function parseRational(s: string): Rational {
  const m = /^\s*(\d+)(?:\s*\/\s*(\d+))?\s*$/.exec(s);
  if (!m) throw new Error(`Invalid rational: "${s}"`);
  const num = Number(m[1]);
  const den = m[2] === undefined ? 1 : Number(m[2]);
  if (num === 0 || den === 0) throw new Error(`Invalid rational: "${s}"`);
  return { num, den };
}

/** Start time of frame N, in seconds: N * den / num. */
export function framesToSeconds(frames: number, fps: Rational): number {
  return (frames * fps.den) / fps.num;
}

/** Nearest frame to a duration/offset in seconds (Math.round). Use for offsets and lags. */
export function secondsToFrames(seconds: number, fps: Rational): number {
  return Math.round((seconds * fps.num) / fps.den);
}

/** Index of the frame displayed at time t (floor, float-noise tolerant). Inverse of seekTime(). */
export function frameAtTime(seconds: number, fps: Rational): number {
  return Math.floor((seconds * fps.num) / fps.den + EPS);
}

/** Time to give a <video> to display frame N: the middle of the frame, (N + 0.5) / fps. */
export function seekTime(frame: number, fps: Rational): number {
  return ((frame + 0.5) * fps.den) / fps.num;
}

/** Number of frames in about one second (Shift+arrow step): the timecode base. */
export function framesPerSecond(fps: Rational): number {
  return timebase(fps);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Non-drop-frame timecode "HH:MM:SS:FF" counted at the integer timebase
 * (23.976 -> 24 frames per timecode second, like Resolve NDF).
 * Negative frames are rendered with a leading "-". Hours are not wrapped at 24.
 */
export function framesToTimecode(frames: number, fps: Rational): string {
  const base = timebase(fps);
  const sign = frames < 0 ? '-' : '';
  let f = Math.abs(Math.trunc(frames));
  const ff = f % base;
  f = (f - ff) / base;
  const ss = f % 60;
  f = (f - ss) / 60;
  const mm = f % 60;
  const hh = (f - mm) / 60;
  return `${sign}${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
}

/** Inverse of framesToTimecode. Accepts ":" or ";" as the last separator. Throws on garbage. */
export function timecodeToFrames(tc: string, fps: Rational): number {
  const m = /^\s*(-?)(\d{1,3}):(\d{2}):(\d{2})[:;.](\d{2})\s*$/.exec(tc);
  if (!m) throw new Error(`Invalid timecode: "${tc}"`);
  const base = timebase(fps);
  const [hh, mm, ss, ff] = [m[2], m[3], m[4], m[5]].map(Number);
  if (mm >= 60 || ss >= 60 || ff >= base) throw new Error(`Invalid timecode: "${tc}"`);
  const total = ((hh * 60 + mm) * 60 + ss) * base + ff;
  return m[1] === '-' ? -total : total;
}
