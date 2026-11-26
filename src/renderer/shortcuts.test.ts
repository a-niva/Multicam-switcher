import { beforeEach, describe, expect, it } from 'vitest';
import { installMockApi, makeProject } from '../../test/helpers';
import { resetStore, useStore } from './store';
import { shortcutFor, type KeyLike } from './shortcuts';

const key = (k: Partial<KeyLike>): KeyLike => ({
  key: '', code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, ...k
});
const press = (k: Partial<KeyLike>) => shortcutFor(key(k))?.();
const s = () => useStore.getState();

beforeEach(() => {
  installMockApi();
  resetStore();
  useStore.setState({ project: makeProject({ angles: 3, durationFrames: 1000 }) });
});

describe('shortcuts', () => {
  it('digit keys cut by physical key (AZERTY "&" = Digit1)', () => {
    s().seek(10);
    press({ key: '"', code: 'Digit3' });
    expect(s().activeAngle).toBe(3);
    press({ key: '1', code: 'Numpad1' });
    expect(s().activeAngle).toBe(1);
  });

  it('arrows step 1 frame, Shift steps 1 s', () => {
    press({ key: 'ArrowRight', code: 'ArrowRight' });
    expect(s().frame).toBe(1);
    press({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    expect(s().frame).toBe(26);
    press({ key: 'ArrowLeft', code: 'ArrowLeft' });
    expect(s().frame).toBe(25);
  });

  it('space toggles playback, Ctrl+Z undoes by letter (AZERTY code KeyW)', () => {
    press({ key: ' ', code: 'Space' });
    expect(s().playing).toBe(true);
    s().seek(50);
    press({ key: '2', code: 'Digit2' });
    expect(s().project!.cuts).toHaveLength(2);
    press({ key: 'z', code: 'KeyW', ctrlKey: true });
    expect(s().project!.cuts).toHaveLength(1);
    press({ key: 'y', code: 'KeyY', ctrlKey: true });
    expect(s().project!.cuts).toHaveLength(2);
  });

  it('escape deselects, unknown keys are ignored', () => {
    s().select(0);
    press({ key: 'Escape', code: 'Escape' });
    expect(s().selection).toBeNull();
    expect(shortcutFor(key({ key: 'a', code: 'KeyQ' }))).toBeNull();
  });
});
