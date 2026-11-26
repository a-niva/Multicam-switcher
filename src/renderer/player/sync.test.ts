import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import { frameAtTime } from '../../shared/time';
import { audibleAngle, clipTime, clockPosition, isPlayable, playerClip, slaveAction } from './sync';

const NTSC = { num: 24000, den: 1001 };
const PAL = { num: 25, den: 1 };

describe('clipTime', () => {
  it('places frame N at the middle of clip frame N - offset (25 fps)', () => {
    const p = makeProject({ angles: 2, offsets: [0, 37], durationFrames: 500 });
    const [a1, a2] = p.angles.map((x) => x.clips[0]);
    expect(clipTime(0, a1, PAL)).toBeCloseTo(0.02, 12);
    expect(clipTime(100, a1, PAL)).toBeCloseTo(4.02, 12);
    expect(clipTime(37, a2, PAL)).toBeCloseTo(0.02, 12);
    expect(clipTime(137, a2, PAL)).toBeCloseTo(4.02, 12);
  });

  it('uses the exact rational rate at 24000/1001', () => {
    const p = makeProject({ fps: NTSC, angles: 2, offsets: [0, 112], durationFrames: 100000 });
    const [a1, a2] = p.angles.map((x) => x.clips[0]);
    // frame 24 at 23.976 fps: (24.5 * 1001) / 24000
    expect(clipTime(24, a1, NTSC)).toBeCloseTo((24.5 * 1001) / 24000, 12);
    // one hour of frames: drift vs 24 fps would be 3.6 s
    const hour = 86314; // ~ 1 h at 23.976
    expect(clipTime(hour + 112, a2, NTSC)).toBeCloseTo(((hour + 0.5) * 1001) / 24000, 9);
  });

  it('round-trips with frameAtTime: the video shows exactly clip frame N - offset', () => {
    for (const fps of [PAL, NTSC]) {
      const p = makeProject({ fps, angles: 1, offsets: [250], durationFrames: 200000 });
      const a = p.angles[0].clips[0];
      for (const f of [250, 251, 1000, 54321, 199999 + 250]) {
        expect(frameAtTime(clipTime(f, a, fps)!, fps)).toBe(f - 250);
      }
    }
  });

  it('is null outside the clip (before the offset and at offset + duration)', () => {
    const p = makeProject({ angles: 1, offsets: [10], durationFrames: 50 });
    const a = p.angles[0].clips[0];
    expect(clipTime(9, a, PAL)).toBeNull();
    expect(clipTime(9.9, a, PAL)).toBeNull();
    expect(clipTime(10, a, PAL)).not.toBeNull();
    expect(clipTime(59.9, a, PAL)).not.toBeNull();
    expect(clipTime(60, a, PAL)).toBeNull();
  });

  it('handles negative offsets (clip started before the timeline)', () => {
    const p = makeProject({ angles: 1, offsets: [-112], durationFrames: 500 });
    expect(clipTime(0, p.angles[0].clips[0], PAL)).toBeCloseTo(112.5 / 25, 12);
  });

  it('follows the fractional clock position while playing', () => {
    const p = makeProject({ angles: 1, offsets: [0] });
    expect(clipTime(10.5, p.angles[0].clips[0], PAL)).toBeCloseTo(11 / 25, 12);
  });
});

describe('clockPosition', () => {
  it('advances at the project rate', () => {
    expect(clockPosition(100, 1000, PAL)).toBeCloseTo(125, 9);
    expect(clockPosition(0, 1001, NTSC)).toBeCloseTo(24, 9);
    expect(Math.floor(clockPosition(0, 1000, NTSC))).toBe(23);
  });
});

describe('slaveAction', () => {
  it('seeks a playing video beyond 2 frames of drift', () => {
    expect(slaveAction(4.0 + 0.081, 4.0, PAL, true)).toEqual({ kind: 'seek', time: 4.0 });
    expect(slaveAction(4.0 - 0.081, 4.0, PAL, true)).toEqual({ kind: 'seek', time: 4.0 });
  });

  it('nudges the rate within 1 ± 3 % below 2 frames', () => {
    const ahead = slaveAction(4.0 + 0.079, 4.0, PAL, true);
    const behind = slaveAction(4.0 - 0.079, 4.0, PAL, true);
    expect(ahead).toEqual({ kind: 'rate', rate: 0.97 });
    expect(behind).toEqual({ kind: 'rate', rate: 1.03 });
    const half = slaveAction(4.0 - 0.02, 4.0, PAL, true); // half a frame behind
    expect(half.kind).toBe('rate');
    if (half.kind === 'rate') expect(half.rate).toBeCloseTo(1.015, 9);
  });

  it('plays at exactly 1x when in sync', () => {
    expect(slaveAction(4.005, 4.0, PAL, true)).toEqual({ kind: 'rate', rate: 1 });
  });

  it('measures drift in frames of the project rate (24000/1001)', () => {
    const frame = 1001 / 24000;
    expect(slaveAction(10 + 1.9 * frame, 10, NTSC, true).kind).toBe('rate');
    expect(slaveAction(10 + 2.1 * frame, 10, NTSC, true).kind).toBe('seek');
  });

  it('seeks a paused video exactly to its target, and leaves it alone once there', () => {
    expect(slaveAction(4.0, 4.02, PAL, false)).toEqual({ kind: 'seek', time: 4.02 });
    expect(slaveAction(4.02, 4.02, PAL, false)).toEqual({ kind: 'none' });
  });
});

describe('audibleAngle', () => {
  it('is angle 1 when it covers the frame', () => {
    const p = makeProject({ angles: 3, offsets: [0, 0, 0] });
    expect(audibleAngle(p, 10)).toBe(1);
  });

  it('falls back to the first available angle when angle 1 is out of range', () => {
    const p = makeProject({ angles: 4, offsets: [100, 50, 0, 0], durationFrames: 500 });
    expect(audibleAngle(p, 20)).toBe(3);
    expect(audibleAngle(p, 60)).toBe(2);
    expect(audibleAngle(p, 100)).toBe(1);
  });

  it('skips angles without audio or without a ready proxy', () => {
    const p = makeProject({
      angles: [{ media: { hasAudio: false } }, { proxy: { status: 'running', videoPath: undefined } }, {}]
    });
    expect(audibleAngle(p, 0)).toBe(3);
  });

  it('is null when nothing covers the frame', () => {
    const p = makeProject({ angles: 1, durationFrames: 10 });
    expect(audibleAngle(p, 10)).toBeNull();
  });
});

describe('one player per angle, several clips', () => {
  // Angle 1: clip A [0, 100), hole [100, 150), clip B [150, 250). Angle 2: one clip [0, 100).
  const p = makeProject({
    angles: [{ clips: [{}, { offsetFrames: 150 }] }, {}],
    durationFrames: 100
  });
  const [a, b] = p.angles[0].clips;

  it('holds the clip covering the frame, the next one during a hole, the last one after the end', () => {
    expect(playerClip(p.angles[0], 0)?.id).toBe(a.id);
    expect(playerClip(p.angles[0], 99)?.id).toBe(a.id);
    expect(playerClip(p.angles[0], 100)?.id).toBe(b.id); // hole: the next clip is preloaded
    expect(playerClip(p.angles[0], 149)?.id).toBe(b.id);
    expect(playerClip(p.angles[0], 150)?.id).toBe(b.id);
    expect(playerClip(p.angles[0], 400)?.id).toBe(b.id);
    expect(playerClip(undefined, 0)).toBeNull();
  });

  it('plays a clip only where it covers the frame (black in the hole)', () => {
    expect(isPlayable(b, 120)).toBe(false);
    expect(isPlayable(b, 150)).toBe(true);
    expect(clipTime(120, b, PAL)).toBeNull();
    expect(clipTime(160, b, PAL)).toBeCloseTo(10.5 / 25, 12); // (frame - clip offset + 0.5) / fps
  });

  it('the sound follows the clip covering the frame', () => {
    expect(audibleAngle(p, 50)).toBe(1);
    expect(audibleAngle(p, 120)).toBeNull();
    expect(audibleAngle(p, 160)).toBe(1);
  });
});
