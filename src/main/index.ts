// Main process entry. Domains fill their own handlers.ts.
//
// MULTICAM_DATA_DIR (optional, for tests): when set, projects, jobs and the media cache all go
// under that folder instead of %APPDATA% / %LOCALAPPDATA%.

import { join, resolve } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import type { InvokeHandlers, MainContext } from '../shared/ipc';
import { createMediaHandlers } from './media/handlers';
import { createProjectHandlers } from './project/handlers';
import { createResolveHandlers } from './resolve/handlers';
import { createSystemHandlers } from './system/handlers';
import { handleMediaScheme, registerMediaScheme } from './system/protocol';

const APP_DIR = 'MulticamSwitcher';
let mainWindow: BrowserWindow | null = null;

registerMediaScheme();
// Without this, Chromium stops requestAnimationFrame (clock, playback) when the window is covered.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

function createContext(): MainContext {
  const dataDir = process.env.MULTICAM_DATA_DIR;
  const appData = dataDir ? resolve(dataDir) : join(app.getPath('appData'), APP_DIR);
  const localAppData = process.env.LOCALAPPDATA ?? join(app.getPath('home'), 'AppData', 'Local');
  const cache = dataDir ? join(appData, 'cache') : join(localAppData, APP_DIR, 'cache');
  return {
    send: (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    },
    paths: {
      appData,
      projects: join(appData, 'projects'),
      jobs: join(appData, 'jobs'),
      cache
    }
  };
}

function registerIpc(ctx: MainContext): void {
  // The annotation makes the compiler check that every channel of InvokeChannels is handled.
  const handlers: InvokeHandlers = {
    ...createMediaHandlers(ctx),
    ...createProjectHandlers(ctx),
    ...createResolveHandlers(ctx),
    ...createSystemHandlers(() => mainWindow)
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (_event, ...args: unknown[]) =>
      (handler as (...a: unknown[]) => unknown)(...args)
    );
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#111111',
    autoHideMenuBar: true,
    title: 'Multicam Switcher',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Dropping a file outside the drop zone must never navigate away from the app.
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

void app.whenReady().then(() => {
  handleMediaScheme();
  registerIpc(createContext());
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
