// User preferences kept between sessions: %APPDATA%\MulticamSwitcher\settings.json.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrepMode } from '../shared/ipc';

export interface Settings {
  /** Resolve install folder picked by the user (Resolve outside its default folder). */
  resolveDir?: string;
  /** How clips are prepared: 'fast' (GPU + CPU) or 'quiet' (GPU only). */
  prepMode?: PrepMode;
}

export function settingsPath(appData: string): string {
  return join(appData, 'settings.json');
}

export function readSettings(appData: string): Settings {
  try {
    return JSON.parse(readFileSync(settingsPath(appData), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

/** Merges `patch` into the saved settings. */
export function updateSettings(appData: string, patch: Settings): Settings {
  const next = { ...readSettings(appData), ...patch };
  mkdirSync(appData, { recursive: true });
  writeFileSync(settingsPath(appData), JSON.stringify(next, null, 2), 'utf8');
  return next;
}
