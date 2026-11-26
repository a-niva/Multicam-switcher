// In-memory mock of window.api for renderer tests (store, players, timeline logic).

import { vi } from 'vitest';
import type { Api, ExportProgress, MediaAddRequest, MediaProgress } from '../../src/shared/ipc';
import type { Angle, Project } from '../../src/shared/types';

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
  /** Override any method (deep-merged per domain). */
  overrides?: { [K in keyof Api]?: Partial<Api[K]> };
}

/** Mock media:add: every file is a 25 fps, 500-frame clip whose proxy is 'pending'. */
export function mockAngle(id: Angle['id'], path: string): Angle {
  return {
    id,
    media: {
      path,
      codec: 'h264',
      isRaw: false,
      width: 960,
      height: 540,
      fps: { num: 25, den: 1 },
      durationFrames: 500,
      hasAudio: true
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
      add: vi.fn(async (req: MediaAddRequest) => ({ angles: req.items.map((i) => mockAngle(i.id, i.path)), rejected: [] })),
      readPeaks: vi.fn(async () => new Int16Array(0).buffer),
      readSyncPcm: vi.fn(async (path: string) => {
        const pcm = opts.syncPcm?.[path] ?? new Int16Array(0);
        return pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
      }),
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
