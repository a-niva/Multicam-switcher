// Web Worker running the audio sync and the concordance off the UI thread (see syncClient.ts).
// It lives as long as the window and keeps the PCM it was sent.

import { SYNC_SAMPLE_RATE } from '../../shared/ipc';
import { SyncEngineCore, type EngineMessage } from './syncJob';

const engine = new SyncEngineCore(SYNC_SAMPLE_RATE);

self.onmessage = (ev: MessageEvent<EngineMessage>) => {
  engine.handle(ev.data, (reply) => self.postMessage(reply));
};
