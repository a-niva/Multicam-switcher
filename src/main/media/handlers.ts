// media:* channels. TODO lot A: replace this whole mock with ffprobe + proxy jobs (PLAN §4).
// Lot A edits only this file and new files under src/main/media/.
//
// The mock returns plausible data so the renderer can be developed before lot A:
// every file is "25 fps, 20 s, 960x540, with audio"; the proxy "renders" in ~2 s and then
// points at the original file (fine for the H.264 fixtures); peaks and sync PCM are synthetic.

import { extname } from 'node:path';
import {
  PEAKS_WINDOW_MS,
  SYNC_SAMPLE_RATE,
  type InvokeHandlers,
  type MainContext,
  type MediaAddResult
} from '../../shared/ipc';
import type { Angle, MediaInfo, ProxyInfo } from '../../shared/types';

const MOCK_SECONDS = 20;
const RAW_EXT = new Set(['.braw', '.r3d', '.ari', '.mxf']);

export function createMediaHandlers(
  ctx: MainContext
): InvokeHandlers<'media:add' | 'media:readPeaks' | 'media:readSyncPcm'> {
  function simulateProxy(path: string): void {
    let progress = 0;
    const timer = setInterval(() => {
      progress = Math.min(1, progress + 0.1);
      const proxy: ProxyInfo =
        progress < 1
          ? { status: 'running', progress }
          : {
              status: 'ready',
              progress: 1,
              videoPath: path,
              syncPcmPath: `${path}.mock-sync.pcm`,
              peaksPath: `${path}.mock-peaks.bin`
            };
      ctx.send('media:progress', { path, proxy });
      if (progress >= 1) clearInterval(timer);
    }, 200);
  }

  return {
    'media:add': (req): MediaAddResult => {
      const fps = req.fps ?? { num: 25, den: 1 };
      const angles: Angle[] = req.items.map(({ id, path }) => {
        const media: MediaInfo = {
          path,
          codec: 'h264',
          isRaw: RAW_EXT.has(extname(path).toLowerCase()),
          width: 960,
          height: 540,
          fps,
          durationFrames: Math.round((MOCK_SECONDS * fps.num) / fps.den),
          hasAudio: true
        };
        simulateProxy(path);
        return { id, media, proxy: { status: 'pending', progress: 0 }, offsetFrames: 0 };
      });
      return { angles, rejected: [] };
    },

    'media:readPeaks': () => {
      const windows = (MOCK_SECONDS * 1000) / PEAKS_WINDOW_MS;
      const peaks = new Int16Array(windows * 2);
      for (let i = 0; i < windows; i++) {
        const a = Math.round(8000 + 6000 * Math.sin(i / 17) * Math.sin(i / 3.1));
        peaks[2 * i] = -Math.abs(a);
        peaks[2 * i + 1] = Math.abs(a);
      }
      return peaks.buffer;
    },

    'media:readSyncPcm': () => {
      const pcm = new Int16Array(MOCK_SECONDS * SYNC_SAMPLE_RATE);
      let x = 12345;
      for (let i = 0; i < pcm.length; i++) {
        x = (x * 1103515245 + 12345) & 0x7fffffff;
        pcm[i] = (x % 8000) - 4000;
      }
      return pcm.buffer;
    }
  };
}
