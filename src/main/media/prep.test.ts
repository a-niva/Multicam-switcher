import { describe, expect, it } from 'vitest';
import type { MediaInfo } from '../../shared/types';
import { createQueue, decodeModeFor, profilesFor, proxyArgs } from './pipeline';

const media: MediaInfo = {
  path: 'C:\\r\\a.mp4', codec: 'h264', isRaw: false, width: 3840, height: 2160,
  fps: { num: 25, den: 1 }, durationFrames: 100, hasAudio: true
};

describe('preparation modes', () => {
  it('fast: one clip decoded by the GPU, the other by the CPU; quiet: GPU only', () => {
    expect([decodeModeFor('fast', 0), decodeModeFor('fast', 1)]).toEqual(['hw', 'sw']);
    expect([decodeModeFor('quiet', 0), decodeModeFor('quiet', 1)]).toEqual(['gpu-scale', 'gpu-scale']);
  });

  it('quiet tries the GPU shrink first (NVIDIA, then AMD), then the usual chain', () => {
    expect(profilesFor('gpu-scale').map((p) => p.name)).toEqual(['nvenc-gpu', 'amf-gpu', 'nvenc', 'amf', 'x264-d3d11va', 'x264']);
    expect(profilesFor('hw').map((p) => p.name)).toEqual(['nvenc', 'amf', 'x264-d3d11va', 'x264']);
  });

  it('CPU decode drops every -hwaccel but still encodes on the GPU first', () => {
    const sw = profilesFor('sw');
    expect(sw.map((p) => p.name)).toEqual(['nvenc', 'amf', 'x264-d3d11va']);
    expect(sw.every((p) => p.input.length === 0)).toBe(true);
    expect(proxyArgs(media.path, media, 'out.mp4', sw[0])).not.toContain('-hwaccel');
  });

  it('GPU shrink keeps the frames on the card (no CPU scale filter)', () => {
    const args = proxyArgs(media.path, media, 'out.mp4', profilesFor('gpu-scale')[0]);
    expect(args.slice(0, 4)).toEqual(['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']);
    expect(args[args.indexOf('-vf') + 1]).toMatch(/^scale_cuda=960:540/);
  });
});

describe('createQueue', () => {
  it('runs 2 jobs at once on distinct slots, reusing freed slots', async () => {
    const enqueue = createQueue(2);
    const seen: number[] = [];
    const releases: (() => void)[] = [];
    const done = Array.from({ length: 3 }, () =>
      new Promise<void>((resolve) =>
        enqueue(
          (slot) =>
            new Promise<void>((release) => {
              seen.push(slot);
              releases.push(() => {
                release();
                resolve();
              });
            })
        )
      )
    );
    await new Promise((r) => setImmediate(r));
    expect(seen).toEqual([0, 1]);
    releases[1]();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(seen).toEqual([0, 1, 1]);
    releases[0]();
    releases[2]();
    await Promise.all(done);
  });
});
