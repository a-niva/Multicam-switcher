// Renderer-side entry point for audio sync, called by the store's runAutoSync().
// Runs correlate() in a Web Worker (sync.worker.ts), one short-lived worker per call.
// Where Worker does not exist (Vitest in Node), it runs the same job synchronously.
// The signature is a frozen contract: the store depends on it.

import { runSync, type SyncInput, type SyncOutput, type SyncReply } from './syncJob';

export type { SyncInput, SyncOutput } from './syncJob';

/** One CorrelationResult per entry of `others`, same order. Rejects if correlation fails. */
export async function computeSync(input: SyncInput): Promise<SyncOutput> {
  if (typeof Worker === 'undefined') return runSync(input);
  const worker = new Worker(new URL('./sync.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<SyncOutput>((resolve, reject) => {
      worker.onmessage = (ev: MessageEvent<SyncReply>) => {
        if (ev.data.ok) resolve(ev.data.results);
        else reject(new Error(ev.data.error));
      };
      worker.onerror = (ev) => reject(new Error(ev.message || 'Erreur pendant la synchronisation.'));
      // Structured clone (no transfer): the caller's arrays stay usable.
      worker.postMessage(input);
    });
  } finally {
    worker.terminate();
  }
}
