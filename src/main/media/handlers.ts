// media:* channels (lot A): ffprobe -> MediaInfo, cached proxy jobs (2 in parallel), file reads.

import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { InvokeHandlers, MainContext, MediaAddResult } from '../../shared/ipc';
import { rationalEquals } from '../../shared/time';
import type { Angle, ProxyInfo, Rational } from '../../shared/types';
import { buildCache, cacheDirFor, createQueue, readCache, readyProxy } from './pipeline';
import { formatFps, MediaError, probeFile } from './probe';

const PARALLEL_JOBS = 2;

function reason(e: unknown): string {
  if (e instanceof MediaError) return e.message;
  if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return 'Fichier introuvable.';
  return 'Fichier illisible.';
}

export function createMediaHandlers(
  ctx: MainContext
): InvokeHandlers<'media:add' | 'media:readPeaks' | 'media:readSyncPcm'> {
  const enqueue = createQueue(PARALLEL_JOBS);
  /** Current ProxyInfo of jobs not finished yet, by cache folder (dedupes re-adds of the same file). */
  const inFlight = new Map<string, ProxyInfo>();

  async function readCacheFile(path: string): Promise<ArrayBuffer> {
    const root = resolve(ctx.paths.cache).toLowerCase() + sep;
    if (!resolve(path).toLowerCase().startsWith(root)) throw new Error(`Hors du cache média : ${path}`);
    const buf = await readFile(path);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  }

  return {
    'media:add': async (req): Promise<MediaAddResult> => {
      const result: MediaAddResult = { angles: [], rejected: [] };
      let refFps: Rational | undefined = req.fps;
      for (const { id, path } of req.items) {
        try {
          const dir = await cacheDirFor(ctx.paths.cache, path);
          const cached = inFlight.has(dir) ? null : await readCache(dir);
          const probe = cached ? { media: { ...cached, path }, audioDelaySec: 0 } : await probeFile(path);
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
            enqueue(async () => {
              const send = (p: ProxyInfo) => {
                inFlight.set(dir, p);
                ctx.send('media:progress', { path, proxy: p });
              };
              try {
                const ready = await buildCache(probe, dir, send);
                inFlight.delete(dir);
                ctx.send('media:progress', { path, proxy: ready });
              } catch (e) {
                inFlight.delete(dir);
                const error = e instanceof Error ? e.message : String(e);
                ctx.send('media:progress', { path, proxy: { status: 'error', progress: 0, error, errorKind: 'failed' } });
              }
            });
          }
          const angle: Angle = { id, media, proxy, offsetFrames: 0 };
          result.angles.push(angle);
        } catch (e) {
          // A refused file (absent, unreadable, wrong rate) needs another file: "Relocaliser".
          result.rejected.push({ path, reason: reason(e), errorKind: 'missing' });
        }
      }
      return result;
    },

    'media:readPeaks': (peaksPath) => readCacheFile(peaksPath),
    'media:readSyncPcm': (syncPcmPath) => readCacheFile(syncPcmPath)
  };
}
