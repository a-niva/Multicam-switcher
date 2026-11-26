// Cache folder per source file and the job that fills it (PLAN §4):
//   <cache>\<hash(path+size+mtime)>\ proxy.mp4, sync.pcm, peaks.bin, meta.json (written last = complete).

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { framesToSeconds } from '../../shared/time';
import type { MediaInfo, ProxyInfo } from '../../shared/types';
import { computePeaks, progressFromLine } from './peaks';
import type { ProbeResult } from './probe';
import { run, toolPath } from './tools';

const PROXY = 'proxy.mp4';
const PCM = 'sync.pcm';
const PEAKS = 'peaks.bin';
const META = 'meta.json';

/** Share of the progress bar given to the audio step (the proxy gets the rest). */
const AUDIO_SHARE = 0.1;

/** Cache folder of a source file. Throws (ENOENT) if the file does not exist. */
export async function cacheDirFor(cacheRoot: string, path: string): Promise<string> {
  const st = await stat(path);
  const key = `${resolve(path).toLowerCase()}|${st.size}|${st.mtimeMs}`;
  return join(cacheRoot, createHash('sha1').update(key).digest('hex').slice(0, 16));
}

/** ProxyInfo of a complete cache folder. Audio files only exist for clips with audio. */
export function readyProxy(dir: string, hasAudio: boolean): ProxyInfo {
  return {
    status: 'ready',
    progress: 1,
    videoPath: join(dir, PROXY),
    ...(hasAudio ? { syncPcmPath: join(dir, PCM), peaksPath: join(dir, PEAKS) } : {})
  };
}

/** MediaInfo of a complete cache folder, or null if it must be (re)built. */
export async function readCache(dir: string): Promise<MediaInfo | null> {
  try {
    const media = JSON.parse(await readFile(join(dir, META), 'utf8')) as MediaInfo;
    const files = media.hasAudio ? [PROXY, PCM, PEAKS] : [PROXY];
    return files.every((f) => existsSync(join(dir, f))) ? media : null;
  } catch {
    return null;
  }
}

/** `mean_volume: -23.4 dB` from ffmpeg's volumedetect output; -Infinity if absent (silent/unreadable). */
export function parseMeanVolume(stderr: string): number {
  const m = /mean_volume:\s*(-?[\d.]+|-inf)\s*dB/i.exec(stderr);
  if (!m || m[1].toLowerCase() === '-inf') return -Infinity;
  return Number(m[1]);
}

/**
 * Index N (for `0:a:N`) of the loudest audio stream, measured on the first 2 minutes.
 * Cameras with several tracks (e.g. a dead channel or an unplugged mic on track 1) sync on the
 * one that actually carries sound. Single-stream files skip the measurement.
 */
export async function loudestAudioStream(path: string, count: number): Promise<number> {
  if (count <= 1) return 0;
  let best = 0;
  let bestDb = -Infinity;
  for (let i = 0; i < count; i++) {
    const res = await run(toolPath('ffmpeg'), [
      '-hide_banner', '-nostdin', '-nostats', '-t', '120', '-i', path,
      '-map', `0:a:${i}`, '-af', 'volumedetect', '-f', 'null', '-'
    ]);
    const db = parseMeanVolume(res.stderr);
    if (db > bestDb) {
      bestDb = db;
      best = i;
    }
  }
  return best;
}

/** Runs ffmpeg with `-progress pipe:1`, reporting a [0, 1] fraction. Returns code, stderr and frames seen. */
async function ffmpeg(args: string[], totalSec: number, onFraction: (f: number) => void) {
  let frames = 0;
  const res = await run(
    toolPath('ffmpeg'),
    ['-hide_banner', '-nostdin', '-v', 'error', '-y', '-progress', 'pipe:1', '-nostats', ...args],
    (line) => {
      const f = progressFromLine(line, totalSec);
      if (f !== null) onFraction(f);
      const m = /^frame=(\d+)/.exec(line);
      if (m) frames = Number(m[1]);
    }
  );
  return { ...res, frames };
}

function failure(step: string, res: { code: number; stderr: string }): Error {
  const detail = res.stderr.split(/\r?\n/).filter(Boolean).pop();
  return new Error(`${step} a échoué (ffmpeg code ${res.code}${detail ? ` : ${detail}` : ''}).`);
}

/**
 * Proxy encoder profiles, tried in order until one encodes a frame:
 * NVIDIA (CUDA decode + NVENC), AMD (AMF; no -hwaccel because AMF would derive its context from
 * the default D3D11 adapter, which fails on mixed NVIDIA/AMD machines), then software x264 with
 * generic Windows hardware decode (d3d11va, any GPU), then pure software.
 */
export const PROXY_PROFILES = [
  {
    name: 'nvenc',
    input: ['-hwaccel', 'cuda'],
    video: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '6M', '-maxrate', '10M']
  },
  { name: 'amf', input: [], video: ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24'] },
  { name: 'x264-d3d11va', input: ['-hwaccel', 'd3d11va'], video: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'] },
  { name: 'x264', input: [], video: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'] }
] as const;
type ProxyProfile = (typeof PROXY_PROFILES)[number];

/** Index of the first profile that worked on this machine (skips known failures on later clips). */
let firstWorkingProfile = 0;

export function proxyArgs(src: string, media: MediaInfo, out: string, profile: ProxyProfile, audioIndex = 0): string[] {
  const { num, den } = media.fps;
  return [
    ...profile.input,
    '-i', src,
    '-map', '0:v:0',
    ...(media.hasAudio ? ['-map', `0:a:${audioIndex}`, '-c:a', 'aac', '-b:a', '160k'] : []),
    '-vf', 'scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:-1:-1,setsar=1,format=yuv420p',
    '-fps_mode', 'cfr', '-r', `${num}/${den}`,
    ...profile.video,
    '-g', '12', '-bf', '0',
    '-movflags', '+faststart', '-write_tmcd', '0', '-f', 'mp4', out
  ];
}

/**
 * Builds the whole cache folder for a probed file. `onProgress` receives the full ProxyInfo
 * (status 'running'; syncPcmPath / peaksPath appear as soon as the audio is ready, before the proxy).
 * Resolves with the 'ready' ProxyInfo; rejects with a French message.
 */
export async function buildCache(
  probe: ProbeResult,
  dir: string,
  onProgress: (proxy: ProxyInfo) => void
): Promise<ProxyInfo> {
  const { media } = probe;
  const totalSec = framesToSeconds(media.durationFrames, media.fps);
  await mkdir(dir, { recursive: true });
  await rm(join(dir, META), { force: true });
  let partial: ProxyInfo = { status: 'running', progress: 0 };
  const report = (progress: number) => {
    partial = { ...partial, progress };
    onProgress(partial);
  };
  report(0);

  // 1. sync.pcm (8 kHz mono s16le, sample 0 = frame 0) and peaks.bin, from the loudest audio stream.
  const streams = probe.audioDelaysSec?.length ?? (media.hasAudio ? 1 : 0);
  const audioIndex = media.hasAudio ? await loudestAudioStream(media.path, streams) : 0;
  if (media.hasAudio) {
    const d = probe.audioDelaysSec?.[audioIndex] ?? probe.audioDelaySec;
    const align = d > 0.0005 ? [`adelay=${Math.round(d * 1000)}:all=1`]
      : d < -0.0005 ? [`atrim=start=${-d}`, 'asetpts=PTS-STARTPTS'] : [];
    const tmp = join(dir, `${PCM}.part`);
    const res = await ffmpeg(
      ['-i', media.path, '-map', `0:a:${audioIndex}`, '-vn', '-sn', '-dn',
        ...(align.length ? ['-af', align.join(',')] : []),
        '-ac', '1', '-ar', '8000', '-f', 's16le', tmp],
      totalSec,
      (f) => report(f * AUDIO_SHARE)
    );
    if (res.code !== 0) throw failure('L’extraction du son', res);
    await rename(tmp, join(dir, PCM));
    const buf = await readFile(join(dir, PCM));
    const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
    await writeFile(join(dir, PEAKS), computePeaks(pcm));
    partial = { ...partial, syncPcmPath: join(dir, PCM), peaksPath: join(dir, PEAKS) };
  }
  report(AUDIO_SHARE);

  // 2. proxy.mp4: first profile that encodes at least one frame (NVIDIA, AMD, then software).
  const tmp = join(dir, `${PROXY}.part`);
  const toBar = (f: number) => report(AUDIO_SHARE + f * (1 - AUDIO_SHARE));
  let i = firstWorkingProfile;
  let res = await ffmpeg(proxyArgs(media.path, media, tmp, PROXY_PROFILES[i], audioIndex), totalSec, toBar);
  while (res.code !== 0 && res.frames === 0 && i < PROXY_PROFILES.length - 1) {
    i++;
    res = await ffmpeg(proxyArgs(media.path, media, tmp, PROXY_PROFILES[i], audioIndex), totalSec, toBar);
  }
  if (res.code !== 0) throw failure('La préparation de la vidéo', res);
  firstWorkingProfile = i;
  await rename(tmp, join(dir, PROXY));

  // 3. meta.json last: its presence marks the folder as complete.
  await writeFile(join(dir, META), JSON.stringify(media, null, 2));
  return readyProxy(dir, media.hasAudio);
}

/** Minimal FIFO limiting the number of concurrent jobs. */
export function createQueue(concurrency: number) {
  let running = 0;
  const waiting: (() => Promise<void>)[] = [];
  const next = () => {
    while (running < concurrency && waiting.length > 0) {
      const job = waiting.shift()!;
      running++;
      void job().finally(() => {
        running--;
        next();
      });
    }
  };
  return (job: () => Promise<void>) => {
    waiting.push(job);
    setImmediate(next);
  };
}
