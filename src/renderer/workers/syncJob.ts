// The sync job itself, shared by the worker and the no-Worker fallback (tests, Node).

import { correlate, type CorrelationResult } from '../../shared/sync/correlate';

export interface SyncInput {
  /** Reference PCM (the reference clip, or a relay clip). */
  ref: Int16Array;
  /** Other clips' PCM, same sample rate (id = clip id). */
  others: { id: string; pcm: Int16Array }[];
}

export type SyncOutput = ({ id: string } & CorrelationResult)[];

export type SyncReply = { ok: true; results: SyncOutput } | { ok: false; error: string };

/** One CorrelationResult per entry of `others`, same order. Throws if a correlation fails. */
export function runSync(input: SyncInput): SyncOutput {
  return input.others.map(({ id, pcm }) => ({ id, ...correlate(input.ref, pcm) }));
}
