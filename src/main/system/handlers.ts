// system:* channels (W0, complete): open a folder, pick a video file.

import { dialog, shell, type BrowserWindow } from 'electron';
import type { InvokeHandlers } from '../../shared/ipc';

export const VIDEO_EXTENSIONS = ['mov', 'mp4', 'mxf', 'braw', 'mkv', 'avi', 'm4v'];

export function createSystemHandlers(
  getWindow: () => BrowserWindow | null
): InvokeHandlers<'system:openFolder' | 'system:pickVideo' | 'system:pickResolve'> {
  return {
    'system:openFolder': async (folder) => {
      const err = await shell.openPath(folder);
      if (err) throw new Error(err);
    },
    'system:pickVideo': async () => {
      const win = getWindow();
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: [{ name: 'Vidéos', extensions: VIDEO_EXTENSIONS }]
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
    },
    'system:pickResolve': async () => {
      const win = getWindow();
      const opts: Electron.OpenDialogOptions = {
        title: 'Où est installé DaVinci Resolve ?',
        defaultPath: 'C:\\Program Files',
        properties: ['openFile'],
        filters: [{ name: 'DaVinci Resolve (Resolve.exe)', extensions: ['exe'] }]
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
    }
  };
}
