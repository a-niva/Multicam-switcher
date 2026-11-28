import type { Angle, AngleId, Clip, Cut, MediaInfo, Project, ProxyInfo, Rational } from '../../src/shared/types';

export type ClipSpec = Partial<Omit<Clip, 'media' | 'proxy'>> & {
  media?: Partial<MediaInfo>;
  proxy?: Partial<ProxyInfo>;
};

/** One angle: either a single clip described inline (offsetFrames, media...) or explicit `clips`. */
export type AngleSpec = Omit<ClipSpec, 'id'> & { id?: AngleId; clips?: ClipSpec[] };

export interface MakeProjectOptions {
  name?: string;
  fps?: Rational;
  /** Number of angles (ids 1..n) or explicit per-angle overrides. Default 2. */
  angles?: number | AngleSpec[];
  /** Default clip length, in frames. Default 500 (20 s at 25 fps). */
  durationFrames?: number;
  /** Offsets of single-clip angles by angle index (0-based), default all 0. */
  offsets?: number[];
  /** Default [{frame: 0, angle: 1}]. */
  cuts?: Cut[];
  syncLocked?: boolean;
  /** Proxy status of every clip, default 'ready' (with fake paths). */
  proxyStatus?: ProxyInfo['status'];
}

/**
 * A valid Project for tests. Clip ids are a<angle>c<n> (n from 1); paths look like
 * C:\\rushes\\cam<angle>.mov (single clip) or C:\\rushes\\cam<angle>_<n>.mov.
 */
export function makeProject(opts: MakeProjectOptions = {}): Project {
  const fps = opts.fps ?? { num: 25, den: 1 };
  const duration = opts.durationFrames ?? 500;
  const specs: AngleSpec[] = Array.isArray(opts.angles)
    ? opts.angles
    : Array.from({ length: opts.angles ?? 2 }, () => ({}));
  const status = opts.proxyStatus ?? 'ready';

  const makeClip = (angle: AngleId, n: number, spec: ClipSpec, single: boolean, fallbackOffset: number): Clip => {
    const id = spec.id ?? `a${angle}c${n}`;
    const path = spec.media?.path ?? (single ? `C:\\rushes\\cam${angle}.mov` : `C:\\rushes\\cam${angle}_${n}.mov`);
    const media: MediaInfo = {
      path,
      codec: 'prores',
      isRaw: false,
      width: 3840,
      height: 2160,
      fps,
      durationFrames: duration,
      hasAudio: true,
      ...spec.media
    };
    const proxy: ProxyInfo =
      status === 'ready'
        ? {
            status,
            progress: 1,
            videoPath: `C:\\cache\\${id}\\proxy.mp4`,
            ...(media.hasAudio ? { syncPcmPath: `C:\\cache\\${id}\\sync.pcm`, peaksPath: `C:\\cache\\${id}\\peaks.bin` } : {}),
            ...spec.proxy
          }
        : { status, progress: status === 'running' ? 0.5 : 0, ...spec.proxy };
    return {
      id,
      media,
      proxy,
      offsetFrames: spec.offsetFrames ?? fallbackOffset,
      ...(spec.syncConfidence !== undefined ? { syncConfidence: spec.syncConfidence } : {}),
      ...(spec.sync ? { sync: spec.sync } : {})
    };
  };

  const angles: Angle[] = specs.map((spec, i) => {
    const id = (spec.id ?? i + 1) as AngleId;
    if (spec.clips) {
      let cursor = 0;
      const clips = spec.clips.map((c, n) => {
        const clip = makeClip(id, n + 1, c, false, cursor);
        cursor = clip.offsetFrames + clip.media.durationFrames;
        return clip;
      });
      return { id, clips: clips.sort((a, b) => a.offsetFrames - b.offsetFrames) };
    }
    const { clips: _ignored, id: _id, ...clipSpec } = spec;
    return { id, clips: [makeClip(id, 1, clipSpec, true, opts.offsets?.[i] ?? 0)] };
  });

  return {
    version: 2,
    name: opts.name ?? 'Test',
    fps,
    angles,
    cuts: opts.cuts ?? (angles.length > 0 ? [{ frame: 0, angle: angles[0].id }] : []),
    syncLocked: opts.syncLocked ?? false
  };
}
