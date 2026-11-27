// In-memory mock of window.api for renderer tests (store, players, timeline logic).

import { vi } from 'vitest';
import type { Api, ExportProgress, MediaAddRequest, MediaProgress } from '../../src/shared/ipc';
import type { Clip, Project } from '../../src/shared/types';

export interface MockApi {
  api: Api;
  /** Last project passed to project:save (null if never saved). */
  saved: () => Project | null;
  /** Push a media:progress event to subscribers. */
  emitMediaProgress(p: MediaProgress): void;
  emitExportProgress(p: ExportProgress): void;
}

export interface MockApiOptions {
  /** Returned by project:loadLast. */
  lastProject?: Project | null;
  /** PCM returned by media:readSyncPcm, by path. Default: empty buffer. */
  syncPcm?: Record<string, Int16Array>;
  /** Per-file details returned by media:scan / media:add, by path (camera tag, date, length). */
  files?: Record<string, { camera?: string; createdAt?: string; durationFrames?: number; hasAudio?: boolean }>;
  /** Dropped folders: media:scan expands a folder path into these files. */
  folders?: Record<string, string[]>;
  /** Override any method (deep-merged per domain). */
  overrides?: { [K in keyof Api]?: Partial<Api[K]> };
}

/** Mock media:add: every file is a 25 fps, 500-frame clip whose proxy is 'pending'. */
export function mockClip(id: string, path: string, extra: MockApiOptions['files'] extends infer F ? (F extends Record<string, infer V> ? V : never) : never = {}): Clip {
  return {
    id,
    media: {
      path,
      codec: 'h264',
      isRaw: false,
      width: 960,
      height: 540,
      fps: { num: 25, den: 1 },
      durationFrames: extra.durationFrames ?? 500,
      hasAudio: extra.hasAudio ?? true,
      ...(extra.camera ? { camera: extra.camera } : {}),
      ...(extra.createdAt ? { createdAt: extra.createdAt } : {})
    },
    proxy: { status: 'pending', progress: 0 },
    offsetFrames: 0
  };
}

export function createMockApi(opts: MockApiOptions = {}): MockApi {
  let saved: Project | null = null;
  const mediaSubs = new Set<(p: MediaProgress) => void>();
  const exportSubs = new Set<(p: ExportProgress) => void>();
  const o = opts.overrides ?? {};

  const api: Api = {
    media: {
      scan: vi.fn(async (paths: string[]) => ({
        files: paths
          .flatMap((p) => opts.folders?.[p] ?? [p])
          .map((path) => {
            const f = opts.files?.[path];
            return { path, ...(f?.camera ? { camera: f.camera } : {}), ...(f?.createdAt ? { createdAt: f.createdAt } : {}) };
          }),
        rejected: []
      })),
      add: vi.fn(async (req: MediaAddRequest) => ({
        clips: req.items.map((i) => mockClip(i.id, i.path, opts.files?.[i.path] ?? {})),
        rejected: []
      })),
      readPeaks: vi.fn(async () => new Int16Array(0).buffer),
      readSyncPcm: vi.fn(async (path: string) => {
        const pcm = opts.syncPcm?.[path] ?? new Int16Array(0);
        return pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
      }),
      getPrepMode: vi.fn(async () => 'fast' as const),
      setPrepMode: vi.fn(async () => undefined),
      onProgress: (cb) => {
        mediaSubs.add(cb);
        return () => mediaSubs.delete(cb);
      },
      ...o.media
    },
    project: {
      save: vi.fn(async (p: Project) => {
        saved = structuredClone(p);
      }),
      loadLast: vi.fn(async () => (opts.lastProject ? structuredClone(opts.lastProject) : null)),
      ...o.project
    },
    export: {
      resolve: vi.fn(async () => ({ folder: 'C:\\rushes\\Multicam_Export', instruction: 'Projet Resolve créé et vérifié.' })),
      setResolvePath: vi.fn(async () => ({ ok: true, message: 'DaVinci Resolve trouvé.' })),
      onProgress: (cb) => {
        exportSubs.add(cb);
        return () => exportSubs.delete(cb);
      },
      ...o.export
    },
    system: {
      openFolder: vi.fn(async () => undefined),
      pickVideo: vi.fn(async () => null),
      pickResolve: vi.fn(async () => null),
      getPathForFile: () => '',
      ...o.system
    }
  };

  return {
    api,
    saved: () => saved,
    emitMediaProgress: (p) => mediaSubs.forEach((cb) => cb(p)),
    emitExportProgress: (p) => exportSubs.forEach((cb) => cb(p))
  };
}

/** Creates a mock and installs it as globalThis.window.api (node test environment). */
export function installMockApi(opts: MockApiOptions = {}): MockApi {
  const mock = createMockApi(opts);
  const g = globalThis as unknown as { window?: { api: Api } };
  g.window = { ...(g.window ?? {}), api: mock.api };
  return mock;
}
