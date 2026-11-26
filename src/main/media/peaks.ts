// peaks.bin builder (format in src/shared/ipc.ts) and ffmpeg -progress parsing.

import { PEAKS_WINDOW_MS, SYNC_SAMPLE_RATE } from '../../shared/ipc';

/** Samples of sync.pcm per peaks window (80 at 8 kHz / 10 ms). */
export const SAMPLES_PER_WINDOW = (SYNC_SAMPLE_RATE * PEAKS_WINDOW_MS) / 1000;

/**
 * [min, max] pairs per PEAKS_WINDOW_MS window of a SYNC_SAMPLE_RATE mono PCM.
 * The last window may be partial; there are ceil(samples / SAMPLES_PER_WINDOW) windows.
 */
export function computePeaks(pcm: Int16Array): Int16Array {
  const windows = Math.ceil(pcm.length / SAMPLES_PER_WINDOW);
  const out = new Int16Array(windows * 2);
  for (let w = 0; w < windows; w++) {
    const end = Math.min(pcm.length, (w + 1) * SAMPLES_PER_WINDOW);
    let min = 32767;
    let max = -32768;
    for (let i = w * SAMPLES_PER_WINDOW; i < end; i++) {
      const v = pcm[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    out[2 * w] = Math.max(min, -32767); // full scale = 32767, symmetric
    out[2 * w + 1] = max;
  }
  return out;
}

/** Fraction [0, 1] from an ffmpeg `-progress` line ("out_time_us=..."), or null for other lines. */
export function progressFromLine(line: string, totalSeconds: number): number | null {
  const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
  if (!m || totalSeconds <= 0) return null;
  return Math.min(1, Math.max(0, Number(m[1]) / 1e6 / totalSeconds));
}
