// The sync job itself, shared by the worker and the no-Worker fallback (tests, Node).

import type { AngleId } from '../../shared/types';
import { correlate, type CorrelationResult } from '../../shared/sync/correlate';

export interface SyncInput {
  /** Reference PCM (angle 1, or the first angle with audio). */
  ref: Int16Array;
  /** Other angles' PCM, same sample rate. */
  others: { id: AngleId; pcm: Int16Array }[];
}

export type SyncOutput = ({ id: AngleId } & CorrelationResult)[];

export type SyncReply = { ok: true; results: SyncOutput } | { ok: false; error: string };

/** One CorrelationResult per entry of `others`, same order. Throws if a correlation fails. */
export function runSync(input: SyncInput): SyncOutput {
  return input.others.map(({ id, pcm }) => ({ id, ...correlate(input.ref, pcm) }));
}
