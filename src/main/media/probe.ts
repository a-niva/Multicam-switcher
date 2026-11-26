// ffprobe JSON -> MediaInfo (pure parsing, tested on recorded outputs) + the ffprobe call.

import { parseRational } from '../../shared/time';
import type { MediaInfo, Rational } from '../../shared/types';
import { run, toolPath } from './tools';

/** Error whose message is a French sentence meant for the user. */
export class MediaError extends Error {}

export interface ProbeResult {
  media: MediaInfo;
  /** Audio start minus video start, in seconds (used to align sync.pcm sample 0 with frame 0). */
  audioDelaySec: number;
  /** Same delay for every audio stream, in stream order (index = N of `0:a:N`). */
  audioDelaysSec?: number[];
}

interface FfStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  nb_frames?: string;
  duration?: string;
  start_time?: string;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
}
interface FfProbe {
  streams?: FfStream[];
  format?: { duration?: string; tags?: Record<string, string> };
}

const STANDARD_RATES: Rational[] = [
  { num: 24000, den: 1001 }, { num: 24, den: 1 }, { num: 25, den: 1 },
  { num: 30000, den: 1001 }, { num: 30, den: 1 }, { num: 48000, den: 1001 }, { num: 48, den: 1 },
  { num: 50, den: 1 }, { num: 60000, den: 1001 }, { num: 60, den: 1 }, { num: 100, den: 1 },
  { num: 120000, den: 1001 }, { num: 120, den: 1 }
];

const RAW_CODECS = new Set(['braw', 'r3d', 'prores_raw']);

function tryRational(s: string | undefined): Rational | null {
  if (!s) return null;
  try {
    return parseRational(s);
  } catch {
    return null; // "0/0" for unknown rates
  }
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Snaps a rate to the nearest standard one (e.g. 2997/100 -> 30000/1001), else null. */
function snapRate(r: Rational | null): Rational | null {
  if (!r) return null;
  const v = r.num / r.den;
  return STANDARD_RATES.find((s) => Math.abs(s.num / s.den - v) / v < 2e-4) ?? null;
}

/** Project fps from r_frame_rate / avg_frame_rate: a standard rate when possible. */
export function pickFps(rFrameRate?: string, avgFrameRate?: string): Rational | null {
  const r = tryRational(rFrameRate);
  const avg = tryRational(avgFrameRate);
  const snapped = snapRate(r) ?? snapRate(avg);
  if (snapped) return { ...snapped };
  const any = r ?? avg;
  if (!any) return null;
  const g = gcd(any.num, any.den);
  return { num: any.num / g, den: any.den / g };
}

/** "23,976", "25", "29,97": fps for French messages. */
export function formatFps(fps: Rational): string {
  return String(Math.round((fps.num / fps.den) * 1000) / 1000).replace('.', ',');
}

function seconds(s: string | undefined): number | null {
  if (!s) return null;
  const hms = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(s); // Matroska tags: "00:00:20.000000000"
  const v = hms ? Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]) : Number(s);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function normalizeTimecode(tc: string | undefined): string | undefined {
  const m = tc ? /^(\d{2}):(\d{2}):(\d{2})[:;.](\d{2})$/.exec(tc.trim()) : null;
  return m ? `${m[1]}:${m[2]}:${m[3]}:${m[4]}` : undefined;
}

/** Lower-cased tag dictionary (tag names differ in case between muxers). */
function lowerTags(tags: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags ?? {})) if (typeof v === 'string' && v.trim()) out[k.toLowerCase()] = v.trim();
  return out;
}

/**
 * Camera signature used to group files into cameras: make + model tags (QuickTime / iPhone /
 * mdta keys), else a brand known to come from one camera family (Sony XAVC, Canon "CAEP"),
 * else the encoder tag of the video stream ("AVC Coding" on Sony bodies). Undefined if none.
 */
export function cameraSignature(format: Record<string, string> | undefined, video: Record<string, string> | undefined): string | undefined {
  const f = lowerTags(format);
  const v = lowerTags(video);
  const make = f['com.apple.quicktime.make'] ?? f.make ?? v.make;
  const model = f['com.apple.quicktime.model'] ?? f.model ?? v.model;
  if (make || model) return [make, model].filter(Boolean).join(' ');
  const brand = f.major_brand ?? '';
  const compatible = f.compatible_brands ?? '';
  if (/^xavc/i.test(brand) || /xavc/i.test(compatible)) return 'Sony XAVC';
  if (/caep/i.test(compatible)) return 'Canon';
  return v.encoder ?? f.encoder;
}

/** creation_time tag as an ISO string (format first, then the video stream). */
export function creationTime(format: Record<string, string> | undefined, video: Record<string, string> | undefined): string | undefined {
  const t = lowerTags(format).creation_time ?? lowerTags(video).creation_time;
  return t && Number.isFinite(Date.parse(t)) ? t : undefined;
}

/** Parses `ffprobe -print_format json -show_format -show_streams`. Throws MediaError. */
export function parseProbe(json: unknown, path: string): ProbeResult {
  const probe = (json ?? {}) as FfProbe;
  const streams = probe.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  if (!video || !video.width || !video.height) {
    throw new MediaError('Fichier illisible : aucune piste vidéo.');
  }
  const fps = pickFps(video.r_frame_rate, video.avg_frame_rate);
  if (!fps) throw new MediaError('Fichier illisible : cadence inconnue.');

  const nbFrames = Number(video.nb_frames);
  let durationFrames: number;
  if (Number.isInteger(nbFrames) && nbFrames > 0) {
    durationFrames = nbFrames;
  } else {
    const sec = seconds(video.duration) ?? seconds(video.tags?.DURATION) ?? seconds(probe.format?.duration);
    if (sec === null) throw new MediaError('Fichier illisible : durée inconnue.');
    durationFrames = Math.round((sec * fps.num) / fps.den);
  }

  const startTimecode =
    normalizeTimecode(probe.format?.tags?.timecode) ??
    normalizeTimecode(video.tags?.timecode) ??
    streams.map((s) => normalizeTimecode(s.tags?.timecode)).find((tc) => tc !== undefined);

  const audios = streams.filter((s) => s.codec_type === 'audio');
  const audio = audios[0];
  const delayOf = (s: FfStream) => {
    const d = Number(s.start_time ?? 0) - Number(video.start_time ?? 0);
    return Number.isFinite(d) ? d : 0;
  };
  const delay = audio ? delayOf(audio) : 0;
  const codec = video.codec_name ?? 'unknown';
  const camera = cameraSignature(probe.format?.tags, video.tags);
  const createdAt = creationTime(probe.format?.tags, video.tags);

  const media: MediaInfo = {
    path,
    codec,
    isRaw: RAW_CODECS.has(codec),
    width: video.width,
    height: video.height,
    fps,
    durationFrames,
    hasAudio: audio !== undefined,
    ...(startTimecode ? { startTimecode } : {}),
    ...(camera ? { camera } : {}),
    ...(createdAt ? { createdAt } : {})
  };
  return { media, audioDelaySec: delay, audioDelaysSec: audios.map(delayOf) };
}

/** Runs ffprobe on a file. Throws MediaError with a French sentence. */
export async function probeFile(path: string): Promise<ProbeResult> {
  const res = await run(toolPath('ffprobe'), [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path
  ]).catch(() => {
    throw new MediaError('ffprobe introuvable : installez ffmpeg dans C:\\ffmpeg\\bin.');
  });
  let json: unknown;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  if (res.code !== 0 || !json) throw new MediaError('Fichier illisible : ce n’est pas une vidéo reconnue.');
  return parseProbe(json, path);
}
