// Web Worker running the audio cross-correlations off the UI thread (see syncClient.ts).

import { runSync, type SyncInput, type SyncReply } from './syncJob';

self.onmessage = (ev: MessageEvent<SyncInput>) => {
  let reply: SyncReply;
  try {
    reply = { ok: true, results: runSync(ev.data) };
  } catch (e) {
    reply = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(reply);
};
