import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  Api,
  EventChannel,
  EventChannels,
  InvokeChannel,
  InvokeChannels,
  Unsubscribe
} from '../shared/ipc';

function invoke<C extends InvokeChannel>(channel: C) {
  return (...args: Parameters<InvokeChannels[C]>) =>
    ipcRenderer.invoke(channel, ...args) as Promise<ReturnType<InvokeChannels[C]>>;
}

function on<E extends EventChannel>(channel: E) {
  return (cb: (payload: EventChannels[E]) => void): Unsubscribe => {
    const listener = (_e: Electron.IpcRendererEvent, payload: EventChannels[E]) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
}

const api: Api = {
  media: {
    scan: invoke('media:scan'),
    add: invoke('media:add'),
    readPeaks: invoke('media:readPeaks'),
    readSyncPcm: invoke('media:readSyncPcm'),
    getPrepMode: invoke('media:getPrepMode'),
    setPrepMode: invoke('media:setPrepMode'),
    onProgress: on('media:progress')
  },
  project: {
    save: invoke('project:save'),
    loadLast: invoke('project:loadLast')
  },
  export: {
    resolve: invoke('export:resolve'),
    setResolvePath: invoke('export:setResolvePath'),
    onProgress: on('export:progress')
  },
  system: {
    openFolder: invoke('system:openFolder'),
    pickVideo: invoke('system:pickVideo'),
    pickResolve: invoke('system:pickResolve'),
    getPathForFile: (file) => webUtils.getPathForFile(file)
  }
};

contextBridge.exposeInMainWorld('api', api);
