// Global renderer state (Zustand). Frozen after W0.
//
// Lots read state with selectors (`useStore((s) => s.frame)`) and change it ONLY through
// the actions below. All montage/sync logic lives in pure functions (src/shared/edit,
// src/shared/sync, src/shared/export); actions just call them and record history.
//
// Frame conventions: `frame` is a project-timeline frame (integer, >= 0). Segment index =
// index of the cut opening the segment (see src/shared/edit/cuts.ts).

import { create } from 'zustand';
import type { ExportProgress, MediaAddResult, MediaProgress } from '../../shared/ipc';
import { SYNC_SAMPLE_RATE } from '../../shared/ipc';
import type { Angle, AngleId, Project } from '../../shared/types';
import { ANGLE_IDS } from '../../shared/types';
import * as edit from '../../shared/edit/cuts';
import { lagToFrames, normalizeOffsets } from '../../shared/sync/correlate';
import { pickReference, resolveSync, strongAngles, weakAngles, type PairResult } from '../../shared/sync/smart';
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
  /** One inline sentence for the user (refused file, sync failure...), or null. No toasts. */
  message: string | null;
  /** Last refused angle key (out of range): the tile blinks when `nonce` changes. */
  flash: { angle: AngleId; nonce: number } | null;
  exportState: ExportState;
}

export interface StoreActions {
  /** Import dropped files into free angle slots (1-4). Creates the project on first import. */
  addMedia(paths: string[]): Promise<void>;
  /** "Rouvrir le dernier projet". Resolves false (and sets `message`) if there is none. */
  loadLast(): Promise<boolean>;
  /** "Réessayer": re-run media:add for an angle in error. */
  retryAngle(id: AngleId): Promise<void>;
  /** "Relocaliser": point an angle to another file (native picker when `path` is omitted). Keeps its offset. */
  relocateAngle(id: AngleId, path?: string): Promise<void>;
  /** Apply a media:progress event (wired by initStore). May trigger runAutoSync(). */
  applyMediaProgress(p: MediaProgress): void;

  /** Set an angle's timeline offset (ignored while sync is locked). Not normalized. */
  setOffset(id: AngleId, offsetFrames: number, opts?: EditOptions): void;
  /** ±N frames on an angle's offset (the ‹ › buttons). Ignored while sync is locked. */
  nudge(id: AngleId, deltaFrames: number): void;
  lockSync(): void;
  unlockSync(): void;
  /** Cross-correlate every angle against the reference (angle 1) and set normalized offsets. */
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
  /** Push the current {cuts, offsets} on the undo stack (start of a drag). */
  checkpoint(): void;
  undo(): void;
  redo(): void;

  play(): void;
  pause(): void;
  togglePlay(): void;
  /** Move the playhead (clamped to [0, duration - 1]). Used by the clock (lot C) and the ruler (lot D). */
  seek(frame: number): void;
  /** ±N frames from the playhead; pauses playback. */
  step(deltaFrames: number): void;

  /** Build the TimelinePlan and call export:resolve. */
  exportToResolve(): Promise<void>;
  /** Pick Resolve.exe (Resolve installed elsewhere), remember it, then export again. */
  locateResolve(): Promise<void>;
  openExportFolder(): Promise<void>;
  clearMessage(): void;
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
  message: null,
  flash: null,
  exportState: { status: 'idle' }
};

let flashNonce = 0;

/** Timeline length of the current project (0 without project). */
export function selectDuration(s: StoreState): number {
  return s.project ? edit.projectDurationFrames(s.project.angles) : 0;
}

/** "Concert/clip.mov" -> "Concert_2611" (folder of the first clip + day/month). */
export function defaultProjectName(firstPath: string, now = new Date()): string {
  const parts = firstPath.split(/[\\/]/).filter(Boolean);
  const folder = parts.length >= 2 ? parts[parts.length - 2] : 'Projet';
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  return `${folder.replace(/[:]/g, '')}_${dd}${mm}`;
}

function sortAngles(angles: Angle[]): Angle[] {
  return [...angles].sort((a, b) => a.id - b.id);
}

/** Merge a media:add result into existing angles (refresh / retry / relocate): keeps offsets. */
function mergeAddResult(project: Project, res: MediaAddResult, paths: Map<AngleId, string>): Project {
  const angles = project.angles.map((a) => {
    if (!paths.has(a.id)) return a;
    const fresh = res.angles.find((x) => x.id === a.id);
    if (fresh) return { ...a, media: fresh.media, proxy: fresh.proxy };
    const rej = res.rejected.find((r) => r.path === paths.get(a.id));
    return {
      ...a,
      proxy: {
        status: 'error' as const,
        progress: 0,
        error: rej?.reason ?? 'Fichier illisible.',
        errorKind: rej?.errorKind ?? 'failed'
      }
    };
  });
  return { ...project, angles };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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

  function allSyncReady(p: Project): boolean {
    const withAudio = p.angles.filter((a) => a.media.hasAudio);
    return withAudio.length > 1 && withAudio.every((a) => a.proxy.syncPcmPath);
  }

  function maybeAutoSync(): void {
    const { project, syncing } = get();
    if (project && !project.syncLocked && !syncing && allSyncReady(project)) void get().runAutoSync();
  }

  async function refreshAngles(items: { id: AngleId; path: string }[]): Promise<void> {
    const p0 = get().project;
    if (!p0 || items.length === 0) return;
    let res: MediaAddResult;
    try {
      res = await api().media.add({ items, fps: p0.fps });
    } catch (e) {
      res = { angles: [], rejected: items.map((i) => ({ path: i.path, reason: errorText(e), errorKind: 'failed' as const })) };
    }
    const p = get().project;
    if (!p) return;
    set({ project: mergeAddResult(p, res, new Map(items.map((i) => [i.id, i.path]))) });
  }

  return {
    ...initialState,

    async addMedia(paths) {
      if (paths.length === 0) return;
      const p = get().project;
      const used = new Set(p?.angles.map((a) => a.id) ?? []);
      const free = ANGLE_IDS.filter((id) => !used.has(id));
      const items = paths.slice(0, free.length).map((path, i) => ({ id: free[i], path }));
      const ignored = paths.length - items.length;
      const notes: string[] = [];
      if (ignored > 0) notes.push(`4 vidéos au maximum : ${ignored} fichier(s) ignoré(s).`);
      if (items.length === 0) {
        set({ message: notes.join(' ') });
        return;
      }
      let res: MediaAddResult;
      try {
        res = await api().media.add({ items, fps: p?.fps });
      } catch (e) {
        set({ message: `Import impossible : ${errorText(e)}` });
        return;
      }
      notes.unshift(...res.rejected.map((r) => `${r.path.split(/[\\/]/).pop()} : ${r.reason}`));
      const cur = get().project;
      if (res.angles.length > 0) {
        if (!cur) {
          const angles = sortAngles(res.angles);
          const project: Project = {
            version: 1,
            name: defaultProjectName(angles[0].media.path),
            fps: angles[0].media.fps,
            angles,
            cuts: [{ frame: 0, angle: angles[0].id }],
            syncLocked: false
          };
          set({ project, frame: 0, past: [], future: [], selection: null, activeAngle: angles[0].id });
        } else {
          const taken = new Set(cur.angles.map((a) => a.id));
          const added = res.angles.filter((a) => !taken.has(a.id));
          const angles = sortAngles([...cur.angles, ...added]);
          const cuts = cur.cuts.length > 0 ? cur.cuts : [{ frame: 0, angle: angles[0].id }];
          set({ project: { ...cur, angles, cuts } });
        }
      }
      set({ message: notes.length > 0 ? notes.join(' ') : null });
      maybeAutoSync();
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
      await refreshAngles(p.angles.map((a) => ({ id: a.id, path: a.media.path })));
      return true;
    },

    async retryAngle(id) {
      const a = get().project?.angles.find((x) => x.id === id);
      if (a) await refreshAngles([{ id, path: a.media.path }]);
    },

    async relocateAngle(id, path) {
      const target = path ?? (await api().system.pickVideo());
      if (target) await refreshAngles([{ id, path: target }]);
    },

    applyMediaProgress(ev) {
      const p = get().project;
      if (!p || !p.angles.some((a) => a.media.path === ev.path)) return;
      set({
        project: {
          ...p,
          angles: p.angles.map((a) => (a.media.path === ev.path ? { ...a, proxy: ev.proxy } : a))
        }
      });
      if (ev.proxy.status === 'ready') maybeAutoSync();
    },

    setOffset(id, offsetFrames, opts) {
      const p = get().project;
      if (!p || p.syncLocked) return;
      const f = Math.round(offsetFrames);
      const a = p.angles.find((x) => x.id === id);
      if (!a || a.offsetFrames === f) return;
      commit(
        { ...p, angles: p.angles.map((x) => (x.id === id ? { ...x, offsetFrames: f } : x)) },
        {},
        opts?.record ?? true
      );
    },

    nudge(id, delta) {
      const a = get().project?.angles.find((x) => x.id === id);
      if (a) get().setOffset(id, a.offsetFrames + delta);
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
      const candidates = p0.angles.filter((a) => a.media.hasAudio && a.proxy.syncPcmPath);
      if (candidates.length < 2) return;
      set({ syncing: true });
      try {
        const read = async (a: Angle) => new Int16Array(await api().media.readSyncPcm(a.proxy.syncPcmPath!));
        const pcms = new Map(await Promise.all(candidates.map(async (a) => [a.id, await read(a)] as const)));
        // Reference = longest audio (not always angle 1); then every other angle against it.
        const refId = pickReference(candidates.map((a) => ({ id: a.id, samples: pcms.get(a.id)!.length })));
        const ref = candidates.find((a) => a.id === refId) ?? candidates[0];
        const others = candidates.filter((a) => a !== ref);
        const direct: PairResult[] = (
          await computeSync({ ref: pcms.get(ref.id)!, others: others.map((a) => ({ id: a.id, pcm: pcms.get(a.id)! })) })
        ).map((r) => ({ ...r, against: ref.id }));
        // Weak angles get a second chance against each well-synced angle (chained lag).
        const weak = weakAngles(direct);
        const relays: PairResult[] = [];
        for (const s of weak.length ? strongAngles(direct) : []) {
          const res = await computeSync({ ref: pcms.get(s)!, others: weak.map((id) => ({ id, pcm: pcms.get(id)! })) });
          relays.push(...res.map((r) => ({ ...r, against: s })));
        }
        const results = resolveSync(ref.id, direct, relays);

        const p = get().project;
        if (!p || p.syncLocked) return;
        const refOffset = p.angles.find((a) => a.id === ref.id)?.offsetFrames ?? 0;
        const raw = p.angles.map((a) => {
          const r = results.find((x) => x.id === a.id);
          if (a.id === ref.id) return { ...a, syncConfidence: undefined };
          if (!r) return a;
          return {
            ...a,
            offsetFrames: refOffset + lagToFrames(r.lagSamples, SYNC_SAMPLE_RATE, p.fps),
            syncConfidence: r.confidence
          };
        });
        const { offsets, shift } = normalizeOffsets(raw.map((a) => a.offsetFrames));
        const angles = raw.map((a, i) => ({ ...a, offsetFrames: offsets[i] }));
        let cuts = edit.normalize(p.cuts.map((c) => ({ ...c, frame: c.frame === 0 ? 0 : c.frame + shift })));
        if (cuts.length === 1) {
          // Untouched montage: open on an angle that is actually filming at frame 0 (else black).
          const first = angles.find((a) => a.id === cuts[0].angle && a.offsetFrames === 0) ?? angles.find((a) => a.offsetFrames === 0);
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
      const project = applySnapshot(p, prev);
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
      const project = applySnapshot(p, next);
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
