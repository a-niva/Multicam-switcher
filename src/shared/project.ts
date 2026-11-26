// Project helpers shared by main and renderer: clip lookups and the v1 -> v2 migration.

import type { Angle, AngleId, Clip, Cut, MediaInfo, Project, ProxyInfo, Rational } from './types';

/** First frame after the clip (exclusive). */
export function clipEnd(c: Clip): number {
  return c.offsetFrames + c.media.durationFrames;
}

/** True if the clip covers project `frame`. */
export function clipCovers(c: Clip, frame: number): boolean {
  return frame >= c.offsetFrames && frame < clipEnd(c);
}

/** Clips sorted by offset (stable), as stored in Angle.clips. */
export function sortClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.offsetFrames - b.offsetFrames);
}

/** Every clip of the project, by angle then offset. */
export function allClips(p: { angles: Angle[] }): Clip[] {
  return p.angles.flatMap((a) => a.clips);
}

/** The clip of `angle` covering `frame`, or null (between two clips, before or after them). */
export function clipAt(angle: Angle | undefined, frame: number): Clip | null {
  return angle?.clips.find((c) => clipCovers(c, frame)) ?? null;
}

/**
 * The clip the angle's player should hold at `frame`: the covering one, else the next one
 * (preloaded during a hole), else the last one. Null for an angle without clips.
 */
export function playerClip(angle: Angle | undefined, frame: number): Clip | null {
  if (!angle || angle.clips.length === 0) return null;
  return clipAt(angle, frame) ?? angle.clips.find((c) => c.offsetFrames > frame) ?? angle.clips[angle.clips.length - 1];
}

export function findClip(p: { angles: Angle[] }, clipId: string): { angle: Angle; clip: Clip; index: number } | null {
  for (const angle of p.angles) {
    const index = angle.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { angle, clip: angle.clips[index], index };
  }
  return null;
}

let idCounter = 0;
/** A new clip id, unique across sessions (time + counter + random). */
export function newClipId(): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `c${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36)}`;
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

interface AngleV1 {
  id: AngleId;
  media: MediaInfo;
  proxy: ProxyInfo;
  offsetFrames: number;
  syncConfidence?: number;
}
interface ProjectV1 {
  version: 1;
  name: string;
  fps: Rational;
  angles: AngleV1[];
  cuts: Cut[];
  syncLocked: boolean;
}

function hasShape(p: Record<string, unknown>): boolean {
  const fps = p.fps as Rational | undefined;
  return (
    typeof p.name === 'string' &&
    Array.isArray(p.angles) &&
    Array.isArray(p.cuts) &&
    typeof fps?.num === 'number' &&
    typeof fps?.den === 'number'
  );
}

/**
 * A loaded project file as a version 2 Project, or null if it is not a project.
 * Version 1 (one file per angle) becomes one clip per angle with the same offset and confidence.
 */
export function migrateProject(raw: unknown): Project | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (!hasShape(p)) return null;
  if (p.version === 2) {
    const ok = (p.angles as Angle[]).every((a) => Array.isArray(a?.clips));
    return ok ? (raw as Project) : null;
  }
  if (p.version !== 1) return null;
  const v1 = raw as ProjectV1;
  if (!v1.angles.every((a) => a && a.media && a.proxy)) return null;
  return {
    version: 2,
    name: v1.name,
    fps: v1.fps,
    cuts: v1.cuts,
    syncLocked: !!v1.syncLocked,
    angles: v1.angles.map((a) => ({
      id: a.id,
      clips: [
        {
          id: `a${a.id}c1`,
          media: a.media,
          proxy: a.proxy,
          offsetFrames: a.offsetFrames,
          ...(a.syncConfidence !== undefined ? { syncConfidence: a.syncConfidence } : {})
        }
      ]
    }))
  };
}
