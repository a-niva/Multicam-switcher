// Renderer-side entry point for the audio sync and the concordance, used by the store.
// One long-lived Web Worker (sync.worker.ts) keeps the PCM of the clips: the store sends each
// clip's sync.pcm once (transferred, not copied), then asks for syncs and concordances by id.
// Where Worker does not exist (Vitest in Node) the same engine runs in-process.

import { SYNC_SAMPLE_RATE } from '../../shared/ipc';
import {
  SyncEngineCore,
  type ConcordanceRequest,
  type ConcordanceResult,
  type EngineMessage,
  type EngineReply,
  type SolvePlacement,
  type SolveRequest
} from './syncJob';

export type { ConcordanceRequest, ConcordanceResult, SolvePlacement, SolveRequest } from './syncJob';

export interface SyncEngine {
  /** Key (sync.pcm path) of the PCM loaded for a clip, if any. */
  loadedKey(id: string): string | undefined;
  /** Hands the PCM of a clip to the engine (the buffer is transferred: do not reuse it). */
  load(id: string, key: string, pcm: Int16Array): void;
  drop(ids: string[]): void;
  sync(request: SolveRequest, onProgress?: (p: number) => void): Promise<SolvePlacement[]>;
  concordance(request: ConcordanceRequest): Promise<ConcordanceResult>;
}

class LocalEngine implements SyncEngine {
  private core = new SyncEngineCore(SYNC_SAMPLE_RATE);
  private keys = new Map<string, string>();
  loadedKey(id: string) {
    return this.keys.get(id);
  }
  load(id: string, key: string, pcm: Int16Array) {
    this.keys.set(id, key);
    this.core.load(id, pcm);
  }
  drop(ids: string[]) {
    for (const id of ids) this.keys.delete(id);
    this.core.drop(ids);
  }
  async sync(request: SolveRequest, onProgress?: (p: number) => void) {
    return this.core.sync(request, onProgress);
  }
  async concordance(request: ConcordanceRequest) {
    return this.core.concordance(request);
  }
}

class WorkerEngine implements SyncEngine {
  private worker: Worker;
  private keys = new Map<string, string>();
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();

  constructor() {
    this.worker = new Worker(new URL('./sync.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<EngineReply>) => {
      const r = ev.data;
      const p = this.pending.get(r.reqId);
      if (!p) return;
      if (r.type === 'progress') return p.progress?.(r.value);
      this.pending.delete(r.reqId);
      if (r.ok) p.resolve(r.value);
      else p.reject(new Error(r.error));
    };
    this.worker.onerror = (ev) => {
      // The worker is gone (out of memory...): fail every request, forget what it held.
      const err = new Error(ev.message || 'Erreur pendant la synchronisation.');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.keys.clear();
    };
  }

  private post(msg: EngineMessage, transfer: Transferable[] = []) {
    this.worker.postMessage(msg, transfer);
  }

  private request<T>(msg: Omit<Extract<EngineMessage, { reqId: number }>, 'reqId'>, progress?: (p: number) => void): Promise<T> {
    const reqId = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(reqId, { resolve: resolve as (v: unknown) => void, reject, progress });
      this.post({ ...msg, reqId } as EngineMessage);
    });
  }

  loadedKey(id: string) {
    return this.keys.get(id);
  }
  load(id: string, key: string, pcm: Int16Array) {
    this.keys.set(id, key);
    this.post({ type: 'load', id, pcm }, [pcm.buffer]);
  }
  drop(ids: string[]) {
    for (const id of ids) this.keys.delete(id);
    this.post({ type: 'drop', ids });
  }
  sync(request: SolveRequest, onProgress?: (p: number) => void) {
    return this.request<SolvePlacement[]>({ type: 'sync', request }, onProgress);
  }
  concordance(request: ConcordanceRequest) {
    return this.request<ConcordanceResult>({ type: 'concordance', request });
  }
}

let engine: SyncEngine | null = null;

/** The engine of this window (created on first use). */
export function getSyncEngine(): SyncEngine {
  if (!engine) engine = typeof Worker === 'undefined' ? new LocalEngine() : new WorkerEngine();
  return engine;
}

/** Forget the engine and everything it holds (tests). */
export function resetSyncEngine(): void {
  engine = null;
}
