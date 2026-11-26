// Manual check of the real pipeline on the fixtures (not a Vitest test: it runs ffmpeg).
//
//   powershell -File scripts/make-fixtures.ps1
//   npx rolldown src/main/media/ingest-fixtures.ts --platform node --format esm -o out/ingest-fixtures.mjs
//   node out/ingest-fixtures.mjs [cacheDir]
//
// Ingests the 4 fixtures in a temporary cache, checks durations and produced files,
// then re-adds them and expects an instant cache hit, plus two refusals.

import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { MainContext, MediaProgress } from '../../shared/ipc';
import type { AngleId, ProxyInfo } from '../../shared/types';
import { createMediaHandlers } from './handlers';
import { SAMPLES_PER_WINDOW } from './peaks';
import { run, toolPath } from './tools';

const root = process.cwd();
const expected = JSON.parse(readFileSync(join(root, 'fixtures', 'expected.json'), 'utf8').replace(/^﻿/, ''));
const cache = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'mcs-cache-'));
const listeners: ((p: MediaProgress) => void)[] = [];
const ctx: MainContext = {
  send: (channel, payload) => {
    if (channel === 'media:progress') listeners.forEach((l) => l(payload as MediaProgress));
  },
  paths: { appData: cache, projects: cache, jobs: cache, cache }
};
const media = createMediaHandlers(ctx);
let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
};

async function main(): Promise<void> {
  console.log(`cache: ${cache}`);
  const items = expected.angles.map((a: { angle: number; file: string }) => ({
    id: a.angle as AngleId,
    path: resolve(root, a.file)
  }));

  // 1. Cold ingest.
  const final = new Map<string, ProxyInfo>();
  const progressSeen = new Map<string, number>();
  const done = new Promise<void>((res) =>
    listeners.push((p) => {
      progressSeen.set(p.path, (progressSeen.get(p.path) ?? 0) + 1);
      if (p.proxy.status === 'ready' || p.proxy.status === 'error') final.set(p.path, p.proxy);
      if (final.size === items.length) res();
    })
  );
  let t0 = Date.now();
  const first = await media['media:add']({ items });
  check(first.rejected.length === 0 && first.angles.length === 4, `add: 4 accepted (${Date.now() - t0} ms)`);
  check(first.angles.every((a) => a.proxy.status === 'pending'), 'add: proxies pending');
  await done;
  console.log(`     jobs finished in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  for (const a of first.angles) {
    const p = final.get(a.media.path)!;
    const name = a.media.path.split(/[\\/]/).pop();
    check(p.status === 'ready', `${name}: ready ${p.error ?? ''} (${progressSeen.get(a.media.path)} progress events)`);
    check(a.media.durationFrames === expected.clipFrames, `${name}: durationFrames ${a.media.durationFrames}`);
    check(a.media.fps.num === 25 && a.media.fps.den === 1 && a.media.hasAudio, `${name}: 25/1 fps, audio`);
    if (p.status !== 'ready') continue;
    const pcmBytes = statSync(p.syncPcmPath!).size;
    const samples = pcmBytes / 2;
    // The AAC/resampler tail may add a few ms at the end; sample 0 = frame 0 is what matters.
    check(Math.abs(samples - 20 * 8000) <= 200, `${name}: sync.pcm ${samples} samples (160000 +- 25 ms)`);
    const peaksBytes = statSync(p.peaksPath!).size;
    check(peaksBytes === Math.ceil(samples / SAMPLES_PER_WINDOW) * 4, `${name}: peaks.bin ${peaksBytes / 4} windows`);
    const pcmBuf = await media['media:readSyncPcm'](p.syncPcmPath!);
    check(pcmBuf.byteLength === pcmBytes, `${name}: readSyncPcm returns the file`);
    check(existsSync(join(p.videoPath!, '..', 'meta.json')), `${name}: meta.json`);

    const probe = await run(toolPath('ffprobe'), [
      '-v', 'error', '-print_format', 'json', '-show_streams', '-count_packets', p.videoPath!
    ]);
    const streams = JSON.parse(probe.stdout).streams as Record<string, unknown>[];
    const v = streams.find((s) => s.codec_type === 'video')!;
    const au = streams.find((s) => s.codec_type === 'audio');
    check(
      v.codec_name === 'h264' && v.width === 960 && v.height === 540 && v.has_b_frames === 0 &&
        Number(v.nb_read_packets) === expected.clipFrames && au?.codec_name === 'aac',
      `${name}: proxy h264 960x540 no-B ${v.nb_read_packets} frames + aac (encoder: ${(v.tags as Record<string, string>)?.encoder})`
    );
    const keys = await run(toolPath('ffprobe'), [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=flags', '-of', 'csv=p=0', p.videoPath!
    ]);
    const flags = keys.stdout.trim().split(/\r?\n/);
    const keyIdx = flags.map((f, i) => (f.startsWith('K') ? i : -1)).filter((i) => i >= 0);
    const gops = keyIdx.slice(1).map((k, i) => k - keyIdx[i]);
    check(gops.length > 0 && gops.every((g) => g === 12), `${name}: GOP 12 (${keyIdx.length} keyframes)`);
  }

  // 2. Warm ingest: cache hit, immediately ready.
  t0 = Date.now();
  const second = await media['media:add']({ items, fps: { num: 25, den: 1 } });
  const ms = Date.now() - t0;
  check(second.angles.length === 4 && second.angles.every((a) => a.proxy.status === 'ready'), `re-add: all ready from cache`);
  check(ms < 500, `re-add: ${ms} ms`);

  // 3. Refusals.
  const notVideo = join(cache, 'not-a-video.mp4');
  writeFileSync(notVideo, 'hello');
  const bad = await media['media:add']({
    items: [
      { id: 1, path: items[0].path },
      { id: 2, path: notVideo },
      { id: 3, path: join(cache, 'missing.mp4') }
    ],
    fps: { num: 24000, den: 1001 }
  });
  bad.rejected.forEach((r) => console.log(`     rejected ${r.path.split(/[\\/]/).pop()}: ${r.reason}`));
  check(bad.angles.length === 0 && bad.rejected.length === 3, 'refusals: fps mismatch, unreadable, missing');

  console.log(failures === 0 ? 'ALL OK' : `${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
