// Global renderer state (Zustand).
//
// Components read state with selectors (`useStore((s) => s.frame)`) and change it ONLY through
// the actions below. All montage/sync logic lives in pure functions (src/shared/edit,
// src/shared/sync, src/shared/media, src/shared/export); actions just call them and record history.
//
// Frame conventions: `frame` is a project-timeline frame (integer, >= 0). Segment index =
// index of the cut opening the segment (see src/shared/edit/cuts.ts).
// Model: an angle (camera) holds several clips, each with its own offset (shared/types.ts).

import { create } from 'zustand';
import type { ExportProgress, MediaAddResult, MediaProgress, MediaScanResult, PrepMode } from '../../shared/ipc';
import { SYNC_SAMPLE_RATE } from '../../shared/ipc';
import type { Angle, AngleId, Clip, Project, ProxyInfo } from '../../shared/types';
import { ANGLE_IDS } from '../../shared/types';
import * as edit from '../../shared/edit/cuts';
import { applyAngleSync, chainClips, clampClipOffset, resolveOverlaps, type ClipSync } from '../../shared/edit/clips';
import { allClips, clipAt, clipEnd, findClip, newClipId, sortClips } from '../../shared/project';
import { baseName, planImport, refusedMessage } from '../../shared/media/group';
import { lagToFrames, normalizeOffsets } from '../../shared/sync/correlate';
import { pickReference, resolveSync, strongClips, weakClips, type PairResult } from '../../shared/sync/smart';
import { buildTimelinePlan } from '../../shared/export/plan';
import { computeSync } from '../workers/syncClient';
import { applySnapshot, pushPast, takeSnapshot, type Snapshot } from './history';

export type { Snapshot } from './history';

export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export interface ExportState {
  status: 'idle' | 'running' | 'done' | 'error';
  step?: string;
  progress?: number;
  folder?: string;
  instruction?: string;
  error?: string;
  /** Resolve was not found: the header offers "Indiquer l'emplacement de Resolve…". */
  needsResolve?: boolean;
}

/** Options of continuous edits (drags). `record: false` skips the undo snapshot: call checkpoint() once at drag start. */
export interface EditOptions {
  record?: boolean;
}

export interface StoreState {
  project: Project | null;
  /** Playhead, project frame. */
  frame: number;
  playing: boolean;
  /** Selected montage segment index, or null. */
  selection: number | null;
  /** Angle on program at the playhead (follows the cuts), null without project. */
  activeAngle: AngleId | null;

  past: Snapshot[];
  future: Snapshot[];
  saveState: SaveState;
  /** True while runAutoSync() is computing. */
  syncing: boolean;
  /** True while dropped files are being read (scan + probe). */
  importing: boolean;
  /** 'fast' (GPU + CPU) or 'quiet' (GPU only): how the next clips are prepared. */
  prepMode: PrepMode;
  /** One inline sentence for the user (refused file, sync failure...), or null. No toasts. */
  message: string | null;
  /** Last refused angle key (out of range): the tile blinks when `nonce` changes. */
  flash: { angle: AngleId; nonce: number } | null;
  exportState: ExportState;
}

export interface AddMediaOptions {
  /** Drop on a camera track: every file joins this angle (no automatic grouping). */
  angle?: AngleId;
}

export interface StoreActions {
  /**
   * Import dropped files and folders: grouped into cameras (shared/media/group.ts), or all on
   * `opts.angle`. New clips are chained after the last clip of their angle. Creates the project
   * on first import; later imports are undoable.
   */
  addMedia(paths: string[], opts?: AddMediaOptions): Promise<void>;
  /** "Rouvrir le dernier projet". Resolves false (and sets `message`) if there is none. */
  loadLast(): Promise<boolean>;
  /** "Réessayer": re-run media:add for a clip in error. */
  retryClip(clipId: string): Promise<void>;
  /** "Retrouver le fichier": point a clip to another file (native picker when `path` is omitted). Keeps its offset. */
  relocateClip(clipId: string, path?: string): Promise<void>;
  /** Apply a media:progress event (wired by initStore). May trigger runAutoSync(). */
  applyMediaProgress(p: MediaProgress): void;

  /** Drag one clip: set its offset, clamped between its neighbours on the angle. Ignored while sync is locked. */
  setClipOffset(clipId: string, offsetFrames: number, opts?: EditOptions): void;
  /** ±N frames on every clip of an angle (the ‹ › buttons). Ignored while sync is locked. */
  nudge(id: AngleId, deltaFrames: number): void;
  /** "Déplacer vers la caméra N": keeps the clip's place if it is free on that camera, else after its last clip. */
  moveClip(clipId: string, angle: AngleId): void;
  /** "Retirer ce clip" (undoable). */
  removeClip(clipId: string): void;
  lockSync(): void;
  unlockSync(): void;
  /** Cross-correlate every clip against the reference clip (longest audio), with relays, and set normalized offsets. */
  runAutoSync(): Promise<void>;

  /** Key 1-4 / tile click: live cut at the playhead (the selection never changes this). */
  pressAngle(angle: AngleId): void;
  /** Live cut at the playhead. False if ignored (same angle, or angle out of range -> flash). Locks sync. */
  cut(angle: AngleId): boolean;
  /** "Couper": split the plan under `frame` (default: playhead) and select its right part. Locks sync. */
  split(frame?: number): boolean;
  setSegmentAngle(index: number, angle: AngleId): void;
  /** Delete the selected segment (merged into the previous one). */
  removeSelected(): void;
  /** Drag a montage cut (left edge of segment cutIndex), clamped by its neighbours. */
  moveCutEdge(cutIndex: number, frame: number, opts?: EditOptions): void;
  select(index: number | null): void;
  /** Push the current {cuts, angles} on the undo stack (start of a drag). */
  checkpoint(): void;
  undo(): void;
  redo(): void;

  play(): void;
  pause(): void;
  togglePlay(): void;
  /** Move the playhead (clamped to [0, duration - 1]). Used by the clock and the ruler. */
  seek(frame: number): void;
  /** ±N frames from the playhead; pauses playback. */
  step(deltaFrames: number): void;

  /** Build the TimelinePlan and call export:resolve. */
  exportToResolve(): Promise<void>;
  /** Pick Resolve.exe (Resolve installed elsewhere), remember it, then export again. */
  locateResolve(): Promise<void>;
  openExportFolder(): Promise<void>;
  clearMessage(): void;
  /** Switch the preparation mode; applies to the clips not started yet. */
  setPrepMode(mode: PrepMode): Promise<void>;
}

export type Store = StoreState & StoreActions;

const api = () => window.api;

const initialState: StoreState = {
  project: null,
  frame: 0,
  playing: false,
  selection: null,
  activeAngle: null,
  past: [],
  future: [],
  saveState: 'idle',
  syncing: false,
  importing: false,
  prepMode: 'fast',
  message: null,
  flash: null,
  exportState: { status: 'idle' }
};

let flashNonce = 0;
/** Latest ProxyInfo received per file path: clips brought back by undo get the current state. */
const latestProxy = new Map<string, ProxyInfo>();

/** Timeline length of the current project (0 without project). */
export function selectDuration(s: StoreState): number {
  return s.project ? edit.projectDurationFrames(s.project.angles) : 0;
}

/**
 * Default project name: the folder holding every imported file (for camera folders cam1, cam2...
 * their common parent) + day/month. "D:\\Concert\\clip.mov" -> "Concert_2611".
 */
export function defaultProjectName(paths: string | string[], now = new Date()): string {
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => p.split(/[\\/]/).filter(Boolean).slice(0, -1));
  let common = list[0] ?? [];
  for (const parts of list.slice(1)) {
    let n = 0;
    while (n < common.length && n < parts.length && common[n].toLowerCase() === parts[n].toLowerCase()) n++;
    common = common.slice(0, n);
  }
  const folder = common.length >= 1 && !/:$/.test(common[common.length - 1]) ? common[common.length - 1] : 'Projet';
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  return `${folder.replace(/[:]/g, '')}_${dd}${mm}`;
}

function sortAngles(angles: Angle[]): Angle[] {
  return [...angles].sort((a, b) => a.id - b.id);
}

/** Replace clips by id (keeps angles, re-sorts and fixes overlaps only where something changed). */
function mapClips(project: Project, fn: (c: Clip) => Clip): Project {
  let changed = false;
  const angles = project.angles.map((a) => {
    const clips = a.clips.map(fn);
    if (clips.every((c, i) => c === a.clips[i])) return a;
    changed = true;
    return { ...a, clips: resolveOverlaps(clips) };
  });
  return changed ? { ...project, angles } : project;
}

/** Merge a media:add result into existing clips (refresh / retry / relocate): keeps offsets. */
function mergeAddResult(project: Project, res: MediaAddResult, paths: Map<string, string>): Project {
  return mapClips(project, (c) => {
    if (!paths.has(c.id)) return c;
    const fresh = res.clips.find((x) => x.id === c.id);
    if (fresh) return { ...c, media: fresh.media, proxy: fresh.proxy };
    const rej = res.rejected.find((r) => r.path === paths.get(c.id));
    return {
      ...c,
      proxy: {
        status: 'error' as const,
        progress: 0,
        error: rej?.reason ?? 'Fichier illisible.',
        errorKind: rej?.errorKind ?? 'failed'
      }
    };
  });
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many.replace('{n}', String(n));
}

export const useStore = create<Store>()((set, get) => {
  /** Commit a new project with an undo snapshot of the previous one. */
  function commit(project: Project, extra: Partial<StoreState> = {}, record = true): void {
    const prev = get().project;
    const patch: Partial<StoreState> = { project, ...extra };
    if (record && prev) {
      patch.past = pushPast(get().past, takeSnapshot(prev));
      patch.future = [];
    }
    if (!('activeAngle' in extra)) {
      patch.activeAngle = edit.angleAt(project.cuts, get().frame) ?? get().activeAngle;
    }
    set(patch);
  }

  /** Every clip with audio has its sync.pcm (clips in error are left out), and there are at least 2. */
  function allSyncReady(p: Project): boolean {
    const withAudio = allClips(p).filter((c) => c.media.hasAudio && c.proxy.status !== 'error');
    return withAudio.length > 1 && withAudio.every((c) => c.proxy.syncPcmPath);
  }

  function maybeAutoSync(): void {
    const { project, syncing } = get();
    if (project && !project.syncLocked && !syncing && allSyncReady(project)) void get().runAutoSync();
  }

  async function refreshClips(items: { id: string; path: string }[]): Promise<void> {
    const p0 = get().project;
    if (!p0 || items.length === 0) return;
    let res: MediaAddResult;
    try {
      res = await api().media.add({ items, fps: p0.fps });
    } catch (e) {
      res = { clips: [], rejected: items.map((i) => ({ path: i.path, reason: errorText(e), errorKind: 'failed' as const })) };
    }
    const p = get().project;
    if (!p) return;
    set({ project: mergeAddResult(p, res, new Map(items.map((i) => [i.id, i.path]))) });
    maybeAutoSync();
  }

  return {
    ...initialState,

    async addMedia(paths, opts) {
      if (paths.length === 0) return;
      set({ importing: true });
      try {
        let scan: MediaScanResult;
        try {
          scan = await api().media.scan(paths);
        } catch (e) {
          set({ message: `Import impossible : ${errorText(e)}` });
          return;
        }
        const notes = scan.rejected.map((r) => `${baseName(r.path)} : ${r.reason}`);
        const p = get().project;
        const known = new Set(p ? allClips(p).map((c) => c.media.path.toLowerCase()) : []);
        const files = scan.files.filter((f) => !known.has(f.path.toLowerCase()));
        const dupes = scan.files.length - files.length;
        if (dupes > 0) notes.push(plural(dupes, 'Ce clip est déjà dans le projet.', '{n} clips sont déjà dans le projet.'));
        if (scan.files.length === 0 && scan.rejected.length === 0) notes.push('Aucune vidéo trouvée.');
        const plan = planImport(p, files, opts?.angle);
        const refused = refusedMessage(plan.refused);
        if (refused) notes.push(refused);
        const items = plan.assignments.flatMap((a) => a.files.map((f) => ({ id: newClipId(), path: f.path, angle: a.angle })));
        if (items.length === 0) {
          set({ message: notes.length > 0 ? notes.join(' ') : null });
          return;
        }

        let res: MediaAddResult;
        try {
          res = await api().media.add({ items: items.map(({ id, path }) => ({ id, path })), fps: p?.fps });
        } catch (e) {
          set({ message: `Import impossible : ${errorText(e)}` });
          return;
        }
        notes.unshift(...res.rejected.map((r) => `${baseName(r.path)} : ${r.reason}`));
        for (const c of res.clips) latestProxy.set(c.media.path, c.proxy);
        const accepted = new Map(res.clips.map((c) => [c.id, c]));
        const cur = get().project;
        let angles = cur?.angles ?? [];
        for (const id of ANGLE_IDS) {
          const fresh = items.filter((i) => i.angle === id && accepted.has(i.id)).map((i) => accepted.get(i.id)!);
          if (fresh.length === 0) continue;
          const existing = angles.find((a) => a.id === id);
          const start = existing && existing.clips.length > 0 ? Math.max(...existing.clips.map(clipEnd)) : 0;
          const clips = chainClips(fresh, start);
          angles = existing
            ? angles.map((a) => (a.id === id ? { ...a, clips: sortClips([...a.clips, ...clips]) } : a))
            : [...angles, { id, clips }];
        }
        angles = sortAngles(angles);
        if (res.clips.length > 0) {
          if (!cur) {
            const project: Project = {
              version: 2,
              name: defaultProjectName(res.clips.map((c) => c.media.path)),
              fps: res.clips[0].media.fps,
              angles,
              cuts: [{ frame: 0, angle: angles[0].id }],
              syncLocked: false
            };
            set({ project, frame: 0, past: [], future: [], selection: null, activeAngle: angles[0].id });
          } else {
            const cuts = cur.cuts.length > 0 ? cur.cuts : [{ frame: 0, angle: angles[0].id }];
            commit({ ...cur, angles, cuts });
          }
        }
        set({ message: notes.length > 0 ? notes.join(' ') : null });
        maybeAutoSync();
      } finally {
        set({ importing: false });
      }
    },

    async loadLast() {
      let p: Project | null;
      try {
        p = await api().project.loadLast();
      } catch (e) {
        set({ message: `Lecture du projet impossible : ${errorText(e)}` });
        return false;
      }
      if (!p) {
        set({ message: 'Aucun projet récent.' });
        return false;
      }
      set({
        ...initialState,
        project: p,
        activeAngle: edit.angleAt(p.cuts, 0) ?? p.angles[0]?.id ?? null
      });
      await refreshClips(allClips(p).map((c) => ({ id: c.id, path: c.media.path })));
      return true;
    },

    async retryClip(clipId) {
      const p = get().project;
      const f = p ? findClip(p, clipId) : null;
      if (f) await refreshClips([{ id: clipId, path: f.clip.media.path }]);
    },

    async relocateClip(clipId, path) {
      const target = path ?? (await api().system.pickVideo());
      if (target) await refreshClips([{ id: clipId, path: target }]);
    },

    applyMediaProgress(ev) {
      latestProxy.set(ev.path, ev.proxy);
      const p = get().project;
      if (!p) return;
      const next = mapClips(p, (c) => (c.media.path === ev.path ? { ...c, proxy: ev.proxy } : c));
      if (next === p) return;
      set({ project: next });
      if (ev.proxy.status === 'ready') maybeAutoSync();
    },

    setClipOffset(clipId, offsetFrames, opts) {
      const p = get().project;
      if (!p || p.syncLocked) return;
      const f = findClip(p, clipId);
      if (!f) return;
      const offset = clampClipOffset(f.angle, clipId, offsetFrames);
      if (offset === f.clip.offsetFrames) return;
      const angles = p.angles.map((a) =>
        a === f.angle ? { ...a, clips: a.clips.map((c) => (c.id === clipId ? { ...c, offsetFrames: offset } : c)) } : a
      );
      commit({ ...p, angles }, {}, opts?.record ?? true);
    },

    nudge(id, delta) {
      const p = get().project;
      if (!p || p.syncLocked || delta === 0) return;
      const a = p.angles.find((x) => x.id === id);
      if (!a || a.clips.length === 0) return;
      const d = Math.round(delta);
      const angles = p.angles.map((x) =>
        x === a ? { ...x, clips: x.clips.map((c) => ({ ...c, offsetFrames: c.offsetFrames + d })) } : x
      );
      commit({ ...p, angles });
    },

    moveClip(clipId, target) {
      const p = get().project;
      const f = p ? findClip(p, clipId) : null;
      if (!p || !f || f.angle.id === target) return;
      const dest = p.angles.find((a) => a.id === target);
      const others = dest?.clips ?? [];
      const free = others.every((c) => clipEnd(c) <= f.clip.offsetFrames || c.offsetFrames >= clipEnd(f.clip));
      const offset = free || others.length === 0 ? f.clip.offsetFrames : Math.max(...others.map(clipEnd));
      const moved: Clip = { ...f.clip, offsetFrames: offset };
      let angles = p.angles
        .map((a) => (a === f.angle ? { ...a, clips: a.clips.filter((c) => c.id !== clipId) } : a))
        .filter((a) => a.clips.length > 0);
      angles = dest
        ? angles.map((a) => (a.id === target ? { ...a, clips: sortClips([...a.clips, moved]) } : a))
        : sortAngles([...angles, { id: target, clips: [moved] }]);
      commit({ ...p, angles });
    },

    removeClip(clipId) {
      const p = get().project;
      const f = p ? findClip(p, clipId) : null;
      if (!p || !f) return;
      const angles = p.angles
        .map((a) => (a === f.angle ? { ...a, clips: a.clips.filter((c) => c.id !== clipId) } : a))
        .filter((a) => a.clips.length > 0);
      commit({ ...p, angles });
    },

    lockSync() {
      const p = get().project;
      if (p && !p.syncLocked) set({ project: { ...p, syncLocked: true } });
    },

    unlockSync() {
      const p = get().project;
      if (p && p.syncLocked) set({ project: { ...p, syncLocked: false } });
    },

    async runAutoSync() {
      const p0 = get().project;
      if (!p0 || p0.syncLocked || get().syncing) return;
      const candidates = allClips(p0).filter((c) => c.media.hasAudio && c.proxy.syncPcmPath);
      if (candidates.length < 2) return;
      set({ syncing: true });
      try {
        const read = async (c: Clip) => new Int16Array(await api().media.readSyncPcm(c.proxy.syncPcmPath!));
        const pcms = new Map(await Promise.all(candidates.map(async (c) => [c.id, await read(c)] as const)));
        const angleOf = new Map(p0.angles.flatMap((a) => a.clips.map((c) => [c.id, a.id] as const)));
        // Reference = clip with the longest audio; then every other clip against it.
        const refId = pickReference(candidates.map((c) => ({ id: c.id, samples: pcms.get(c.id)!.length })));
        const ref = candidates.find((c) => c.id === refId) ?? candidates[0];
        const others = candidates.filter((c) => c !== ref);
        const direct: PairResult[] = (
          await computeSync({ ref: pcms.get(ref.id)!, others: others.map((c) => ({ id: c.id, pcm: pcms.get(c.id)! })) })
        ).map((r) => ({ ...r, against: ref.id }));
        // Weak clips get another chance against each well-synced clip of another camera (chained
        // lag), round after round while new clips become usable relays.
        const relays: PairResult[] = [];
        const usedRelays = new Set<string>();
        let results = resolveSync(ref.id, direct, relays);
        for (let round = 0; round < 3; round++) {
          const weak = weakClips(results);
          const fresh = strongClips(results).filter((id) => !usedRelays.has(id));
          if (weak.length === 0 || fresh.length === 0) break;
          for (const s of fresh) {
            usedRelays.add(s);
            const targets = weak.filter((id) => angleOf.get(id) !== angleOf.get(s));
            if (targets.length === 0) continue;
            const res = await computeSync({ ref: pcms.get(s)!, others: targets.map((id) => ({ id, pcm: pcms.get(id)! })) });
            relays.push(...res.map((r) => ({ ...r, against: s })));
          }
          results = resolveSync(ref.id, direct, relays);
        }

        const p = get().project;
        if (!p || p.syncLocked) return;
        const refOffset = findClip(p, ref.id)?.clip.offsetFrames ?? ref.offsetFrames;
        const placed = new Map<string, ClipSync>([[ref.id, { offsetFrames: refOffset }]]);
        for (const r of results) {
          placed.set(r.id, { offsetFrames: refOffset + lagToFrames(r.lagSamples, SYNC_SAMPLE_RATE, p.fps), confidence: r.confidence });
        }
        const synced = p.angles.map((a) => applyAngleSync(a, placed));
        const { offsets, shift } = normalizeOffsets(allClips({ angles: synced }).map((c) => c.offsetFrames));
        let k = 0;
        const angles = synced.map((a) => ({ ...a, clips: a.clips.map((c) => ({ ...c, offsetFrames: offsets[k++] })) }));
        let cuts = edit.normalize(p.cuts.map((c) => ({ ...c, frame: c.frame === 0 ? 0 : c.frame + shift })));
        if (cuts.length === 1) {
          // Untouched montage: open on an angle that is actually filming at frame 0 (else black).
          const first = angles.find((a) => a.id === cuts[0].angle && clipAt(a, 0)) ?? angles.find((a) => clipAt(a, 0));
          if (first) cuts = [{ frame: 0, angle: first.id }];
        }
        commit({ ...p, angles, cuts }, { message: null });
      } catch (e) {
        set({ message: `Synchro automatique impossible : ${errorText(e)}` });
      } finally {
        set({ syncing: false });
      }
    },

    pressAngle(angle) {
      // Keys 1-4 / tile click ALWAYS cut live at the playhead: that is the whole point of the
      // app. Changing an existing plan goes through Shift+1-4 or the right-click menu.
      get().cut(angle);
    },

    cut(angle) {
      const { project: p, frame } = get();
      if (!p) return false;
      if (!edit.isAngleAvailable(p, angle, frame)) {
        set({ flash: { angle, nonce: ++flashNonce } });
        return false;
      }
      const cuts = edit.cutAt(p.cuts, frame, angle);
      if (cuts === p.cuts) return false;
      commit({ ...p, cuts, syncLocked: true }, { activeAngle: angle, selection: null });
      return true;
    },

    split(at) {
      const s = get();
      const p = s.project;
      if (!p) return false;
      const f = Math.round(at ?? s.frame);
      if (f >= selectDuration(s)) return false;
      const cuts = edit.splitAt(p.cuts, f);
      if (cuts === p.cuts) return false;
      commit({ ...p, cuts, syncLocked: true }, { selection: edit.segmentIndexAt(cuts, f) });
      return true;
    },

    setSegmentAngle(index, angle) {
      const p = get().project;
      if (!p || index < 0 || index >= p.cuts.length) return;
      const start = p.cuts[index].frame;
      const cuts = edit.setSegmentAngle(p.cuts, index, angle);
      if (cuts === p.cuts) return;
      commit({ ...p, cuts }, { selection: edit.segmentIndexAt(cuts, start) });
    },

    removeSelected() {
      const { project: p, selection } = get();
      if (!p || selection === null) return;
      const cuts = edit.removeSegment(p.cuts, selection);
      if (cuts === p.cuts) return;
      commit({ ...p, cuts }, { selection: null });
    },

    moveCutEdge(cutIndex, frame, opts) {
      const p = get().project;
      if (!p) return;
      const cuts = edit.moveCutEdge(p.cuts, cutIndex, frame, selectDuration(get()));
      if (cuts === p.cuts) return;
      commit({ ...p, cuts }, {}, opts?.record ?? true);
    },

    select(index) {
      const p = get().project;
      set({ selection: p && index !== null && index >= 0 && index < p.cuts.length ? index : null });
    },

    checkpoint() {
      const p = get().project;
      if (p) set({ past: pushPast(get().past, takeSnapshot(p)), future: [] });
    },

    undo() {
      const { project: p, past, future } = get();
      if (!p || past.length === 0) return;
      const prev = past[past.length - 1];
      const project = applySnapshot(p, prev, (path) => latestProxy.get(path));
      set({
        project,
        past: past.slice(0, -1),
        future: [...future, takeSnapshot(p)],
        selection: null,
        activeAngle: edit.angleAt(project.cuts, get().frame) ?? get().activeAngle
      });
    },

    redo() {
      const { project: p, past, future } = get();
      if (!p || future.length === 0) return;
      const next = future[future.length - 1];
      const project = applySnapshot(p, next, (path) => latestProxy.get(path));
      set({
        project,
        past: pushPast(past, takeSnapshot(p)),
        future: future.slice(0, -1),
        selection: null,
        activeAngle: edit.angleAt(project.cuts, get().frame) ?? get().activeAngle
      });
    },

    play() {
      if (get().project) set({ playing: true });
    },

    pause() {
      if (get().playing) set({ playing: false });
    },

    togglePlay() {
      if (get().playing) get().pause();
      else get().play();
    },

    seek(frame) {
      const s = get();
      if (!s.project) return;
      const last = Math.max(0, selectDuration(s) - 1);
      const f = Math.min(last, Math.max(0, Math.round(frame)));
      const activeAngle = edit.angleAt(s.project.cuts, f) ?? s.activeAngle;
      if (f !== s.frame || activeAngle !== s.activeAngle) set({ frame: f, activeAngle });
    },

    step(delta) {
      get().pause();
      get().seek(get().frame + delta);
    },

    async exportToResolve() {
      const p = get().project;
      if (!p || get().exportState.status === 'running') return;
      set({ exportState: { status: 'running', step: 'Préparation', progress: 0 } });
      try {
        const plan = buildTimelinePlan(p);
        const res = await api().export.resolve(plan);
        set({ exportState: { status: 'done', folder: res.folder, instruction: res.instruction, needsResolve: res.needsResolve } });
      } catch (e) {
        set({ exportState: { status: 'error', error: errorText(e) } });
      }
    },

    async locateResolve() {
      const exe = await api().system.pickResolve();
      if (!exe) return;
      const r = await api().export.setResolvePath(exe);
      if (!r.ok) {
        set({ exportState: { ...get().exportState, instruction: r.message } });
        return;
      }
      await get().exportToResolve();
    },

    async openExportFolder() {
      const folder = get().exportState.folder;
      if (!folder) return;
      try {
        await api().system.openFolder(folder);
      } catch (e) {
        set({ message: `Ouverture du dossier impossible : ${errorText(e)}` });
      }
    },

    clearMessage() {
      if (get().message !== null) set({ message: null });
    },

    async setPrepMode(mode) {
      if (mode === get().prepMode) return;
      set({ prepMode: mode });
      try {
        await api().media.setPrepMode(mode);
      } catch (e) {
        set({ message: `Changement de mode impossible : ${errorText(e)}` });
      }
    }
  };
});

/** Reset to the initial state (tests). */
export function resetStore(): void {
  useStore.setState({ ...initialState });
}

export interface InitOptions {
  /** Autosave debounce, ms. */
  saveDelayMs?: number;
}

/**
 * Wire IPC events and the debounced autosave. Call once from main.tsx (and in tests after
 * installing the window.api mock). Returns a cleanup function.
 */
export function initStore(opts: InitOptions = {}): () => void {
  const delay = opts.saveDelayMs ?? 600;
  void api().media.getPrepMode().then((prepMode) => useStore.setState({ prepMode }), () => undefined);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> = Promise.resolve();

  const flush = () => {
    timer = null;
    const project = useStore.getState().project;
    if (!project) return;
    useStore.setState({ saveState: 'saving' });
    saving = saving
      .then(() => api().project.save(project))
      .then(
        () => {
          if (timer === null) useStore.setState({ saveState: 'saved' });
        },
        () => useStore.setState({ saveState: 'error' })
      );
  };

  const unsubStore = useStore.subscribe((s, prev) => {
    if (s.project === prev.project || !s.project) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, delay);
    if (s.saveState !== 'pending') useStore.setState({ saveState: 'pending' });
  });
  const unsubMedia = api().media.onProgress((p) => useStore.getState().applyMediaProgress(p));
  const unsubExport = api().export.onProgress((p: ExportProgress) => {
    const st = useStore.getState().exportState;
    if (st.status === 'running') useStore.setState({ exportState: { ...st, step: p.step, progress: p.progress } });
  });

  return () => {
    if (timer) clearTimeout(timer);
    unsubStore();
    unsubMedia();
    unsubExport();
  };
}
