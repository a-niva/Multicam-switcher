// peaks.bin cache, keyed by path (format: see PEAKS_WINDOW_MS in shared/ipc.ts).

type Entry = Int16Array | 'loading' | 'error';

const cache = new Map<string, Entry>();

/**
 * Peaks of `path` if already loaded, else null. The first call starts the read and calls
 * `onLoad` once it lands (so the caller can redraw). A failed read is not retried.
 */
export function getPeaks(path: string, onLoad: () => void): Int16Array | null {
  const e = cache.get(path);
  if (e instanceof Int16Array) return e;
  if (e === undefined) {
    cache.set(path, 'loading');
    window.api.media.readPeaks(path).then(
      (buf) => {
        cache.set(path, new Int16Array(buf, 0, buf.byteLength >> 1));
        onLoad();
      },
      () => cache.set(path, 'error')
    );
  }
  return null;
}
