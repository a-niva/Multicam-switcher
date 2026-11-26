// Undo/redo by snapshots of {cuts, offsets} (PLAN §7). Pure helpers used by the store.

import type { AngleId, Cut, Project } from '../../shared/types';

export interface Snapshot {
  cuts: Cut[];
  offsets: { id: AngleId; offsetFrames: number }[];
}

export const HISTORY_LIMIT = 200;

export function takeSnapshot(project: Project): Snapshot {
  return {
    cuts: project.cuts,
    offsets: project.angles.map((a) => ({ id: a.id, offsetFrames: a.offsetFrames }))
  };
}

/** Applies a snapshot; angles absent from the snapshot keep their offset. */
export function applySnapshot(project: Project, s: Snapshot): Project {
  return {
    ...project,
    cuts: s.cuts,
    angles: project.angles.map((a) => {
      const o = s.offsets.find((x) => x.id === a.id);
      return o && o.offsetFrames !== a.offsetFrames ? { ...a, offsetFrames: o.offsetFrames } : a;
    })
  };
}

export function pushPast(past: Snapshot[], s: Snapshot): Snapshot[] {
  const next = [...past, s];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}
