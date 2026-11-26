// The 7 keyboard shortcuts (PLAN §8), wired to store actions.
// Digits use KeyboardEvent.code (top row or numpad) so they work on AZERTY without Shift;
// Ctrl+Z / Ctrl+Y use KeyboardEvent.key so they follow the layout's letters.

import type { AngleId } from '../shared/types';
import { framesPerSecond } from '../shared/time';
import { useStore } from './store';

export const SHORTCUTS = [
  { keys: 'Espace', action: 'Lecture / pause' },
  { keys: '1–4', action: "Coupe vers l'angle N (ou change l'angle du segment sélectionné)" },
  { keys: '← →', action: '±1 image (Shift : ±1 s)' },
  { keys: 'Suppr', action: 'Supprime le segment sélectionné' },
  { keys: 'Ctrl+Z', action: 'Annuler' },
  { keys: 'Ctrl+Y', action: 'Rétablir' },
  { keys: 'Échap', action: 'Désélectionne' }
] as const;

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
}

const DIGIT_CODES: Record<string, AngleId> = {
  Digit1: 1, Digit2: 2, Digit3: 3, Digit4: 4,
  Numpad1: 1, Numpad2: 2, Numpad3: 3, Numpad4: 4
};

/** The store action for a key, or null if the key is not a shortcut. Pure mapping (testable). */
export function shortcutFor(e: KeyLike): (() => void) | null {
  const s = useStore.getState();
  if (e.altKey || e.metaKey) return null;
  if (e.ctrlKey) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) return () => s.undo();
    if (k === 'y') return () => s.redo();
    return null;
  }
  const angle = DIGIT_CODES[e.code];
  if (angle) return e.repeat ? () => undefined : () => s.pressAngle(angle);
  switch (e.code) {
    case 'Space':
      return e.repeat ? () => undefined : () => s.togglePlay();
    case 'ArrowLeft':
    case 'ArrowRight': {
      const dir = e.code === 'ArrowLeft' ? -1 : 1;
      const n = e.shiftKey && s.project ? framesPerSecond(s.project.fps) : 1;
      return () => s.step(dir * n);
    }
    case 'Delete':
      return () => s.removeSelected();
    case 'Escape':
      return () => s.select(null);
  }
  return null;
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

/** Install the global keydown listener. Returns the uninstall function. */
export function installShortcuts(target: Window = window): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (isTyping(e.target)) return;
    const action = shortcutFor(e);
    if (!action) return;
    e.preventDefault();
    action();
  };
  target.addEventListener('keydown', onKey);
  return () => target.removeEventListener('keydown', onKey);
}
