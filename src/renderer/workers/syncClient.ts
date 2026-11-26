// Renderer-side entry point for audio sync, called by the store's runAutoSync().
// Lot B owns src/renderer/workers/**: TODO lot B: run correlate() in a Web Worker
// (e.g. new Worker(new URL('./sync.worker.ts', import.meta.url), { type: 'module' }))
// and keep this exact signature, which the frozen store depends on.

import type { AngleId } from '../../shared/types';
import { correlate, type CorrelationResult } from '../../shared/sync/correlate';

export interface SyncInput {
  /** Reference PCM (angle 1, or the first angle with audio). */
  ref: Int16Array;
  /** Other angles' PCM, same sample rate. */
  others: { id: AngleId; pcm: Int16Array }[];
}

export type SyncOutput = ({ id: AngleId } & CorrelationResult)[];

/** One CorrelationResult per entry of `others`, same order. Rejects if correlation fails. */
export async function computeSync(input: SyncInput): Promise<SyncOutput> {
  // Naive placeholder: runs on the UI thread.
  return input.others.map(({ id, pcm }) => ({ id, ...correlate(input.ref, pcm) }));
}
