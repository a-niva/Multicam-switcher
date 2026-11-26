// Undo/redo by snapshots of {cuts, angles} (PLAN §7). Pure helpers used by the store.
// A snapshot holds the whole camera layout (which clip on which angle, offsets, confidences), so
// moving / removing / importing clips is undoable too. Media and proxy state are NOT history:
// applying a snapshot always takes the freshest ones (current project, else `latest`).

import type { Angle, Clip, Cut, Project, ProxyInfo } from '../../shared/types';
import { allClips } from '../../shared/project';

export interface Snapshot {
  cuts: Cut[];
  angles: Angle[];
}

export const HISTORY_LIMIT = 200;

export function takeSnapshot(project: Project): Snapshot {
  return { cuts: project.cuts, angles: project.angles };
}

/**
 * Applies a snapshot. Clips still in the project keep their current media / proxy; clips coming
 * back (undo of a removal) take the latest proxy known for their file, if any.
 */
export function applySnapshot(
  project: Project,
  s: Snapshot,
  latest: (path: string) => ProxyInfo | undefined = () => undefined
): Project {
  const current = new Map(allClips(project).map((c) => [c.id, c]));
  const fresh = (c: Clip): Clip => {
    const now = current.get(c.id);
    if (now) return now.media === c.media && now.proxy === c.proxy ? c : { ...c, media: now.media, proxy: now.proxy };
    const proxy = latest(c.media.path);
    return proxy && proxy !== c.proxy ? { ...c, proxy } : c;
  };
  return {
    ...project,
    cuts: s.cuts,
    angles: s.angles.map((a) => ({ ...a, clips: a.clips.map(fresh) }))
  };
}

export function pushPast(past: Snapshot[], s: Snapshot): Snapshot[] {
  const next = [...past, s];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}
