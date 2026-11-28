// Design tokens for code that cannot use CSS variables (canvas drawing in the timeline).
// Keep in sync with :root in styles.css.

import type { AngleId } from '../shared/types';

export const ANGLE_COLORS: Record<AngleId, string> = {
  1: '#4c8dff', // blue
  2: '#3fbf6f', // green
  3: '#f0a830', // amber
  4: '#ee5d9b' // pink
};

export const COLORS = {
  bg: '#111111',
  surface: '#1a1a1a',
  surface2: '#232323',
  border: '#2c2c2c',
  text: '#d8d8d8',
  textDim: '#8a8a8a',
  danger: '#ff6b5e',
  /** Sound concordance band: matches / weak / contradicts / nobody else films (hatched). */
  ok: '#4cc38a',
  warn: '#e0a43a',
  none: '#3a3a3a'
} as const;

export const SPACE = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 } as const;
