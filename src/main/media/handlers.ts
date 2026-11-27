// media:* channels (lot A): folder scan, ffprobe -> MediaInfo, cached proxy jobs (2 in parallel), file reads.

import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { VIDEO_EXTENSIONS, type InvokeHandlers, type PrepMode, type MainContext, type MediaAddResult, type MediaScanResult } from '../../shared/ipc';
import { rationalEquals } from '../../shared/time';
import type { Clip, ProxyInfo, Rational } from '../../shared/types';
import { buildCache, cacheDirFor, createQueue, decodeModeFor, readCache, readyProxy } from './pipeline';
import { readSettings, updateSettings } from '../settings';
import { formatFps, MediaError, probeFile, type ProbeResult } from './probe';

const PARALLEL_JOBS = 2;

/** Folders are walked this deep at most (a card holds a few levels: PRIVATE\M4ROOT\CLIP). */
const MAX_DEPTH = 8;

function isVideoFile(name: string): boolean {
  return VIDEO_EXTENSIONS.includes(extname(name).slice(1).toLowerCase());
}

/** Video files under `dir` (recursive, sorted by name), hidden folders skipped. */
export async function listVideos(dir: string, depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('._')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listVideos(p, depth + 1)));
    else if (e.isFile() && isVideoFile(e.name)) out.push(p);
  }
  return out;
}

function reason(e: unknown): string {
  if (e instanceof MediaError) return e.message;
  if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return 'Fichier introuvable.';
  return 'Fichier illisible.';
}

export function createMediaHandlers(
  ctx: MainContext
): InvokeHandlers<'media:scan' | 'media:add' | 'media:readPeaks' | 'media:readSyncPcm' | 'media:getPrepMode' | 'media:setPrepMode'> {
  const enqueue = createQueue(PARALLEL_JOBS);
  /** 'fast' (GPU + CPU) by default; read once, changed live by media:setPrepMode for the next clips. */
  let prepMode: PrepMode = readSettings(ctx.paths.appData).prepMode ?? 'fast';
  /** Current ProxyInfo of jobs not finished yet, by cache folder (dedupes re-adds of the same file). */
  const inFlight = new Map<string, ProxyInfo>();
  /** ffprobe results by cache folder (path + size + mtime): media:scan then media:add probe once. */
  const probes = new Map<string, ProbeResult>();

  async function probeCached(dir: string, path: string): Promise<ProbeResult> {
    const hit = probes.get(dir);
    if (hit) return { ...hit, media: { ...hit.media, path } };
    const probe = await probeFile(path);
    probes.set(dir, probe);
    return probe;
  }

  async function readCacheFile(path: string): Promise<ArrayBuffer> {
    const root = resolve(ctx.paths.cache).toLowerCase() + sep;
    if (!resolve(path).toLowerCase().startsWith(root)) throw new Error(`Hors du cache média : ${path}`);
    const buf = await readFile(path);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  }

  return {
    'media:scan': async (paths): Promise<MediaScanResult> => {
      const result: MediaScanResult = { files: [], rejected: [] };
      const seen = new Set<string>();
      for (const p of paths) {
        let files: string[];
        try {
          files = (await stat(p)).isDirectory() ? await listVideos(p) : [p];
        } catch (e) {
          result.rejected.push({ path: p, reason: reason(e), errorKind: 'missing' });
          continue;
        }
        for (const path of files) {
          const key = resolve(path).toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          try {
            const dir = await cacheDirFor(ctx.paths.cache, path);
            const { media } = await probeCached(dir, path); // fresh tags, even for files cached by an older version
            result.files.push({
              path,
              ...(media.camera ? { camera: media.camera } : {}),
              ...(media.createdAt ? { createdAt: media.createdAt } : {})
            });
          } catch (e) {
            result.rejected.push({ path, reason: reason(e), errorKind: 'missing' });
          }
        }
      }
      return result;
    },

    'media:add': async (req): Promise<MediaAddResult> => {
      const result: MediaAddResult = { clips: [], rejected: [] };
      let refFps: Rational | undefined = req.fps;
      for (const { id, path } of req.items) {
        try {
          const dir = await cacheDirFor(ctx.paths.cache, path);
          const cached = inFlight.has(dir) ? null : await readCache(dir);
          const tags = probes.get(dir)?.media;
          const probe = cached
            ? { media: { ...cached, camera: tags?.camera ?? cached.camera, createdAt: tags?.createdAt ?? cached.createdAt, path }, audioDelaySec: 0 }
            : await probeCached(dir, path);
          if (probe.media.camera === undefined) delete probe.media.camera;
          if (probe.media.createdAt === undefined) delete probe.media.createdAt;
          const { media } = probe;
          if (refFps && !rationalEquals(media.fps, refFps)) {
            throw new MediaError(
              `Cadence différente du premier clip (${formatFps(media.fps)} i/s au lieu de ${formatFps(refFps)} i/s).`
            );
          }
          refFps ??= media.fps;

          let proxy: ProxyInfo;
          if (cached) {
            proxy = readyProxy(dir, media.hasAudio);
          } else if (inFlight.has(dir)) {
            proxy = inFlight.get(dir)!;
          } else {
            proxy = { status: 'pending', progress: 0 };
            inFlight.set(dir, proxy);
            enqueue(async (slot) => {
              const send = (p: ProxyInfo) => {
                inFlight.set(dir, p);
                ctx.send('media:progress', { path, proxy: p });
              };
              try {
                const ready = await buildCache(probe, dir, send, decodeModeFor(prepMode, slot));
                inFlight.delete(dir);
                ctx.send('media:progress', { path, proxy: ready });
              } catch (e) {
                inFlight.delete(dir);
                const error = e instanceof Error ? e.message : String(e);
                ctx.send('media:progress', { path, proxy: { status: 'error', progress: 0, error, errorKind: 'failed' } });
              }
            });
          }
          const clip: Clip = { id, media, proxy, offsetFrames: 0 };
          result.clips.push(clip);
        } catch (e) {
          // A refused file (absent, unreadable, wrong rate) needs another file: "Relocaliser".
          result.rejected.push({ path, reason: reason(e), errorKind: 'missing' });
        }
      }
      return result;
    },

    'media:readPeaks': (peaksPath) => readCacheFile(peaksPath),
    'media:readSyncPcm': (syncPcmPath) => readCacheFile(syncPcmPath),
    'media:getPrepMode': () => prepMode,
    'media:setPrepMode': (mode) => {
      prepMode = mode;
      updateSettings(ctx.paths.appData, { prepMode: mode });
    }
  };
}
