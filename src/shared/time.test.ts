import { describe, expect, it } from 'vitest';
import {
  fpsToNumber,
  frameAtTime,
  framesPerSecond,
  framesToSeconds,
  framesToTimecode,
  parseRational,
  rationalEquals,
  secondsToFrames,
  seekTime,
  timebase,
  timecodeToFrames
} from './time';
import type { Rational } from './types';

const FPS25: Rational = { num: 25, den: 1 };
const FPS2398: Rational = { num: 24000, den: 1001 };
const RATES: [string, Rational][] = [
  ['25', FPS25],
  ['24000/1001', FPS2398]
];

// 3 h of material at each rate, sampled densely at the start and sparsely after.
function sampleFrames(fps: Rational): number[] {
  const out: number[] = [];
  for (let n = 0; n < 2000; n++) out.push(n);
  const end = Math.ceil(3 * 3600 * fpsToNumber(fps));
  for (let n = 2000; n < end; n += 997) out.push(n);
  out.push(end);
  return out;
}

describe('rationals', () => {
  it('parses ffprobe style rates', () => {
    expect(parseRational('24000/1001')).toEqual(FPS2398);
    expect(parseRational('25/1')).toEqual(FPS25);
    expect(parseRational('25')).toEqual(FPS25);
    expect(() => parseRational('0/0')).toThrow();
    expect(() => parseRational('abc')).toThrow();
  });
  it('compares rates by value', () => {
    expect(rationalEquals(FPS2398, { num: 48000, den: 2002 })).toBe(true);
    expect(rationalEquals(FPS25, FPS2398)).toBe(false);
  });
  it('timebase is the rounded rate', () => {
    expect(timebase(FPS25)).toBe(25);
    expect(timebase(FPS2398)).toBe(24);
    expect(framesPerSecond(FPS2398)).toBe(24);
  });
});

describe.each(RATES)('time at %s fps', (_label, fps) => {
  it('frames -> seconds -> frames round-trips without drift (> 1 h)', () => {
    for (const n of sampleFrames(fps)) {
      expect(secondsToFrames(framesToSeconds(n, fps), fps)).toBe(n);
    }
  });

  it('seekTime is the middle of the frame and frameAtTime inverts it', () => {
    for (const n of sampleFrames(fps)) {
      const t = seekTime(n, fps);
      expect(t).toBeGreaterThan(framesToSeconds(n, fps));
      expect(t).toBeLessThan(framesToSeconds(n + 1, fps));
      expect(frameAtTime(t, fps)).toBe(n);
    }
  });

  it('frameAtTime floors at exact frame boundaries', () => {
    for (const n of sampleFrames(fps)) {
      expect(frameAtTime(framesToSeconds(n, fps), fps)).toBe(n);
    }
  });

  it('timecode round-trips (> 1 h)', () => {
    for (const n of sampleFrames(fps)) {
      expect(timecodeToFrames(framesToTimecode(n, fps), fps)).toBe(n);
    }
  });
});

describe('exact values', () => {
  it('25 fps', () => {
    expect(framesToSeconds(25, FPS25)).toBe(1);
    expect(seekTime(0, FPS25)).toBeCloseTo(0.02, 12);
    expect(framesToTimecode(0, FPS25)).toBe('00:00:00:00');
    expect(framesToTimecode(24, FPS25)).toBe('00:00:00:24');
    expect(framesToTimecode(25, FPS25)).toBe('00:00:01:00');
    // 1 h 2 min 3 s 4 f
    expect(framesToTimecode(((1 * 60 + 2) * 60 + 3) * 25 + 4, FPS25)).toBe('01:02:03:04');
    expect(timecodeToFrames('01:00:00:00', FPS25)).toBe(90000);
    expect(framesToTimecode(-37, FPS25)).toBe('-00:00:01:12');
    expect(timecodeToFrames('-00:00:01:12', FPS25)).toBe(-37);
  });

  it('23.976 fps (NDF, timebase 24)', () => {
    // 24 frames last 1.001 s of real time
    expect(framesToSeconds(24, FPS2398)).toBeCloseTo(1.001, 12);
    expect(framesToTimecode(24, FPS2398)).toBe('00:00:01:00');
    expect(framesToTimecode(86400, FPS2398)).toBe('01:00:00:00');
    // one hour of timecode is 3603.6 s of real time
    expect(framesToSeconds(86400, FPS2398)).toBeCloseTo(3603.6, 9);
    // one hour of real time is 86313.686 frames -> nearest 86314
    expect(secondsToFrames(3600, FPS2398)).toBe(86314);
    expect(frameAtTime(3600, FPS2398)).toBe(86313);
    expect(timecodeToFrames('00:00:10;12', FPS2398)).toBe(252);
  });

  it('rejects bad timecodes', () => {
    expect(() => timecodeToFrames('00:00:00:25', FPS25)).toThrow();
    expect(() => timecodeToFrames('00:61:00:00', FPS25)).toThrow();
    expect(() => timecodeToFrames('nope', FPS25)).toThrow();
  });
});
