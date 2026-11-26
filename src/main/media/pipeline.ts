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

function proxyArgs(src: string, media: MediaInfo, out: string, nvenc: boolean): string[] {
  const { num, den } = media.fps;
  const video = nvenc
    ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '6M', '-maxrate', '10M']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'];
  return [
    ...(nvenc ? ['-hwaccel', 'cuda'] : []),
    '-i', src,
    '-map', '0:v:0',
    ...(media.hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k'] : []),
    '-vf', 'scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:-1:-1,setsar=1,format=yuv420p',
    '-fps_mode', 'cfr', '-r', `${num}/${den}`,
    ...video,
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

  // 1. sync.pcm (8 kHz mono s16le, sample 0 = frame 0) and peaks.bin.
  if (media.hasAudio) {
    const d = probe.audioDelaySec;
    const align = d > 0.0005 ? [`adelay=${Math.round(d * 1000)}:all=1`]
      : d < -0.0005 ? [`atrim=start=${-d}`, 'asetpts=PTS-STARTPTS'] : [];
    const tmp = join(dir, `${PCM}.part`);
    const res = await ffmpeg(
      ['-i', media.path, '-map', '0:a:0', '-vn', '-sn', '-dn',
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

  // 2. proxy.mp4: NVENC, or libx264 if NVENC fails before encoding any frame.
  const tmp = join(dir, `${PROXY}.part`);
  const toBar = (f: number) => report(AUDIO_SHARE + f * (1 - AUDIO_SHARE));
  let res = await ffmpeg(proxyArgs(media.path, media, tmp, true), totalSec, toBar);
  if (res.code !== 0 && res.frames === 0) {
    res = await ffmpeg(proxyArgs(media.path, media, tmp, false), totalSec, toBar);
  }
  if (res.code !== 0) throw failure('La création du proxy', res);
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
