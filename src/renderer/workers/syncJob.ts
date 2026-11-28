// The sync engine itself, shared by the Web Worker (sync.worker.ts) and the in-process fallback
// (tests, Node). It keeps the PCM of the clips between calls, so a concordance refresh after a
// manual move does not read the files again.

import { AudioIndex } from '../../shared/sync/match';
import { solveSync, type SolvePlacement, type SolveRequest } from '../../shared/sync/solve';
import { concordanceFor, decimate, type ConcordanceClip } from '../../shared/sync/concordance';
import type { Rational } from '../../shared/types';

export type { SolvePlacement, SolveRequest } from '../../shared/sync/solve';
export type { ConcordanceClip } from '../../shared/sync/concordance';

export interface ConcordanceRequest {
  fps: Rational;
  /** Every clip with its current place (the partners). */
  clips: ConcordanceClip[];
  /** Clips to compute. */
  targets: string[];
}

export type ConcordanceResult = Record<string, (number | null)[]>;

/** Messages to the worker. `pcm` buffers are transferred. */
export type EngineMessage =
  | { type: 'load'; id: string; pcm: Int16Array }
  | { type: 'drop'; ids: string[] }
  | { type: 'sync'; reqId: number; request: SolveRequest }
  | { type: 'concordance'; reqId: number; request: ConcordanceRequest };

/** Messages from the worker. */
export type EngineReply =
  | { type: 'progress'; reqId: number; value: number }
  | { type: 'result'; reqId: number; ok: true; value: unknown }
  | { type: 'result'; reqId: number; ok: false; error: string };

export class SyncEngineCore {
  private index: AudioIndex;
  private decimated = new Map<string, Float32Array>();
  readonly sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.index = new AudioIndex(sampleRate);
  }

  load(id: string, pcm: Int16Array): void {
    this.index.set(id, pcm);
    this.decimated.delete(id);
  }

  drop(ids: string[]): void {
    for (const id of ids) {
      this.index.delete(id);
      this.decimated.delete(id);
    }
  }

  sync(request: SolveRequest, onProgress?: (p: number) => void): SolvePlacement[] {
    // Envelopes first (most of the reading of the samples), then the placement.
    const withAudio = request.clips.filter((c) => this.index.hasAudio(c.id));
    withAudio.forEach((c, i) => {
      this.index.env(c.id);
      onProgress?.((0.2 * (i + 1)) / withAudio.length);
    });
    return solveSync(request, this.index, (p) => onProgress?.(0.2 + 0.8 * p));
  }

  concordance(request: ConcordanceRequest): ConcordanceResult {
    const signal = (id: string): Float32Array | null => {
      if (!this.index.hasAudio(id)) return null;
      let d = this.decimated.get(id);
      if (!d) {
        d = decimate(this.index.samples(id)!, this.sampleRate);
        this.decimated.set(id, d);
      }
      return d;
    };
    const out: ConcordanceResult = {};
    for (const id of request.targets) {
      const clip = request.clips.find((c) => c.id === id);
      if (clip) out[id] = concordanceFor(clip, request.clips, signal, request.fps);
    }
    return out;
  }

  /** Runs one message (worker side); returns the reply of a request, nothing for load/drop. */
  handle(msg: EngineMessage, post: (r: EngineReply) => void): void {
    if (msg.type === 'load') return this.load(msg.id, msg.pcm);
    if (msg.type === 'drop') return this.drop(msg.ids);
    try {
      const value =
        msg.type === 'sync'
          ? this.sync(msg.request, (p) => post({ type: 'progress', reqId: msg.reqId, value: p }))
          : this.concordance(msg.request);
      post({ type: 'result', reqId: msg.reqId, ok: true, value });
    } catch (e) {
      post({ type: 'result', reqId: msg.reqId, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
}
