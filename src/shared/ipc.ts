// Typed IPC contract between main and renderer. Frozen after W0.
//
// - Invoke channels (renderer -> main, request/response) are listed in `InvokeChannels`.
// - Event channels (main -> renderer, push) are listed in `EventChannels`.
// - Each main-process domain implements its channels in its own handlers.ts
//   (media: lot A, resolve: lot E, project + system: W0). src/main/index.ts registers
//   them all once; it never needs to change when a domain fills its handlers.
// - The renderer only talks to main through `window.api` (type `Api`, exposed by the preload).

import type { Clip, Project, ProxyInfo, Rational, TimelinePlan } from './types';

// ---------------------------------------------------------------------------
// Media file formats shared by lot A (writer) and lots B/C/D (readers)
// ---------------------------------------------------------------------------

/** sync.pcm: raw mono signed 16-bit little-endian PCM at this rate, sample 0 = clip frame 0. */
export const SYNC_SAMPLE_RATE = 8000;

/**
 * peaks.bin: raw signed 16-bit little-endian pairs [min, max] (full scale = 32767),
 * one pair per PEAKS_WINDOW_MS of clip time, window 0 starting at clip frame 0.
 * Read it as `new Int16Array(buffer)`: min of window i at [2*i], max at [2*i + 1].
 */
export const PEAKS_WINDOW_MS = 10;

/**
 * Custom protocol serving local files (proxies) to the renderer with Range support,
 * registered in src/main/index.ts. Use `toMediaUrl(proxy.videoPath)` as a <video> src.
 */
export const MEDIA_SCHEME = 'mcmedia';

export function toMediaUrl(absolutePath: string): string {
  return `${MEDIA_SCHEME}://file/${encodeURIComponent(absolutePath)}`;
}

/** Inverse of toMediaUrl (used by the main-process protocol handler). */
export function fromMediaUrl(url: string): string {
  const prefix = `${MEDIA_SCHEME}://file/`;
  if (!url.startsWith(prefix)) throw new Error(`Not a media URL: ${url}`);
  return decodeURIComponent(url.slice(prefix.length).split(/[?#]/)[0]);
}

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

/**
 * media:scan request: dropped paths, files and/or folders. Folders are walked recursively and
 * only their video files are kept (VIDEO_EXTENSIONS); dropped files are kept as they are.
 * Every file is probed, so the renderer can group them into cameras (shared/media/group.ts).
 */
export interface MediaScanResult {
  files: { path: string; camera?: string; createdAt?: string }[];
  rejected: { path: string; reason: string; errorKind: 'missing' | 'failed' }[];
}

/** File extensions kept when a folder is dropped (lower case, no dot). */
export const VIDEO_EXTENSIONS = ['mov', 'mp4', 'mxf', 'braw', 'mkv', 'avi', 'm4v', 'mts', 'm2ts'];

/**
 * media:add request. The renderer chooses the id of each new clip (shared/project.ts newClipId)
 * and passes the project fps when a project already exists, so main can refuse a file whose
 * rate differs (the first accepted clip fixes the rate when `fps` is absent).
 */
export interface MediaAddRequest {
  items: { id: string; path: string }[];
  fps?: Rational;
}

/**
 * media:add response. Accepted files come back as Clips (offsetFrames 0, proxy usually
 * 'pending' / 'running', or 'ready' on a cache hit); proxy progress then arrives via
 * `media:progress`. Refused files come back in `rejected` with one French sentence each
 * (e.g. "Cadence différente du premier clip (29,97 i/s au lieu de 25 i/s).").
 */
export interface MediaAddResult {
  clips: Clip[];
  rejected: { path: string; reason: string; errorKind: 'missing' | 'failed' }[];
}

/** media:progress event: the full, current ProxyInfo of the clip(s) at `path` (Clip.media.path). */
export interface MediaProgress {
  path: string;
  proxy: ProxyInfo;
}

/** export:resolve response: the export folder and the one-line instruction shown to the user. */
export interface ExportResult {
  folder: string;
  instruction: string; // one French sentence shown in the header after the export
  /** True when DaVinci Resolve was not found: the UI offers to locate Resolve.exe. */
  needsResolve?: boolean;
}

/** How clips are prepared: 'fast' = GPU and CPU together (~1.7x), 'quiet' = GPU only, CPU left free. */
export type PrepMode = 'fast' | 'quiet';

export interface ResolvePathResult {
  ok: boolean;
  message: string;
}

/** export:progress event. `progress` in [0, 1]; `step` is a short French label. */
export interface ExportProgress {
  step: string;
  progress: number;
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

export interface InvokeChannels {
  /** Expand dropped files / folders into probed video files. Never throws for a bad file. */
  'media:scan': (paths: string[]) => MediaScanResult;
  /** Probe files, start proxy jobs. Never throws for a bad file: it goes to `rejected`. */
  'media:add': (req: MediaAddRequest) => MediaAddResult;
  /** Contents of a peaks.bin (see PEAKS_WINDOW_MS). */
  'media:readPeaks': (peaksPath: string) => ArrayBuffer;
  /** Contents of a sync.pcm (see SYNC_SAMPLE_RATE). */
  'media:readSyncPcm': (syncPcmPath: string) => ArrayBuffer;
  /** Preparation mode (saved between sessions); a change applies to the next clips prepared. */
  'media:getPrepMode': () => PrepMode;
  'media:setPrepMode': (mode: PrepMode) => void;

  /** Write %APPDATA%\MulticamSwitcher\projects\<name>.mcam.json (atomic). */
  'project:save': (project: Project) => void;
  /** Most recently saved project, or null if none. */
  'project:loadLast': () => Project | null;

  /** Write plan.json + .otio, install and launch the Resolve script (PLAN §9). */
  'export:resolve': (plan: TimelinePlan) => ExportResult;
  /** Remember where Resolve.exe is (Resolve installed outside the default folder). */
  'export:setResolvePath': (resolveExe: string) => ResolvePathResult;

  /** Open a folder in Explorer ("Ouvrir le dossier"). */
  'system:openFolder': (folder: string) => void;
  /** Native file picker for one video ("Retrouver le fichier"). Null if cancelled. */
  'system:pickVideo': () => string | null;
  /** Native file picker for Resolve.exe. Null if cancelled. */
  'system:pickResolve': () => string | null;
}

export interface EventChannels {
  'media:progress': MediaProgress;
  'export:progress': ExportProgress;
}

export type InvokeChannel = keyof InvokeChannels;
export type EventChannel = keyof EventChannels;

/** Main-side implementation of a subset of channels (sync or async). */
export type InvokeHandlers<K extends InvokeChannel = InvokeChannel> = {
  [C in K]: (
    ...args: Parameters<InvokeChannels[C]>
  ) => ReturnType<InvokeChannels[C]> | Promise<ReturnType<InvokeChannels[C]>>;
};

/** What every domain handler factory receives from src/main/index.ts. */
export interface MainContext {
  /** Push an event to the renderer (no-op if the window is gone). */
  send<E extends EventChannel>(channel: E, payload: EventChannels[E]): void;
  paths: {
    /** %APPDATA%\MulticamSwitcher */
    appData: string;
    /** %APPDATA%\MulticamSwitcher\projects */
    projects: string;
    /** %APPDATA%\MulticamSwitcher\jobs */
    jobs: string;
    /** %LOCALAPPDATA%\MulticamSwitcher\cache */
    cache: string;
  };
}

// ---------------------------------------------------------------------------
// Renderer API (window.api)
// ---------------------------------------------------------------------------

type Invoke<C extends InvokeChannel> = (
  ...args: Parameters<InvokeChannels[C]>
) => Promise<ReturnType<InvokeChannels[C]>>;

export type Unsubscribe = () => void;

export interface Api {
  media: {
    scan: Invoke<'media:scan'>;
    add: Invoke<'media:add'>;
    readPeaks: Invoke<'media:readPeaks'>;
    readSyncPcm: Invoke<'media:readSyncPcm'>;
    getPrepMode: Invoke<'media:getPrepMode'>;
    setPrepMode: Invoke<'media:setPrepMode'>;
    onProgress(cb: (p: MediaProgress) => void): Unsubscribe;
  };
  project: {
    save: Invoke<'project:save'>;
    loadLast: Invoke<'project:loadLast'>;
  };
  export: {
    resolve: Invoke<'export:resolve'>;
    setResolvePath: Invoke<'export:setResolvePath'>;
    onProgress(cb: (p: ExportProgress) => void): Unsubscribe;
  };
  system: {
    openFolder: Invoke<'system:openFolder'>;
    pickVideo: Invoke<'system:pickVideo'>;
    pickResolve: Invoke<'system:pickResolve'>;
    /** Absolute path of a dropped File (Electron webUtils; File.path no longer exists). */
    getPathForFile(file: File): string;
  };
}
