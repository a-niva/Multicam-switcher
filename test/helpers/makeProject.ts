import type { Angle, AngleId, Cut, MediaInfo, Project, ProxyInfo, Rational } from '../../src/shared/types';

export type AngleSpec = Partial<Omit<Angle, 'media' | 'proxy'>> & {
  media?: Partial<MediaInfo>;
  proxy?: Partial<ProxyInfo>;
};

export interface MakeProjectOptions {
  name?: string;
  fps?: Rational;
  /** Number of angles (ids 1..n) or explicit per-angle overrides. Default 2. */
  angles?: number | AngleSpec[];
  /** Default clip length for every angle, in frames. Default 500 (20 s at 25 fps). */
  durationFrames?: number;
  /** Offsets by angle index (0-based), default all 0. */
  offsets?: number[];
  /** Default [{frame: 0, angle: 1}]. */
  cuts?: Cut[];
  syncLocked?: boolean;
  /** Proxy status of every angle, default 'ready' (with fake paths). */
  proxyStatus?: ProxyInfo['status'];
}

/** A valid Project for tests. Paths look like C:\\rushes\\cam<N>.mov. */
export function makeProject(opts: MakeProjectOptions = {}): Project {
  const fps = opts.fps ?? { num: 25, den: 1 };
  const duration = opts.durationFrames ?? 500;
  const specs: AngleSpec[] = Array.isArray(opts.angles)
    ? opts.angles
    : Array.from({ length: opts.angles ?? 2 }, () => ({}));
  const status = opts.proxyStatus ?? 'ready';

  const angles: Angle[] = specs.map((spec, i) => {
    const id = (spec.id ?? i + 1) as AngleId;
    const path = spec.media?.path ?? `C:\\rushes\\cam${id}.mov`;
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
            syncPcmPath: `C:\\cache\\${id}\\sync.pcm`,
            peaksPath: `C:\\cache\\${id}\\peaks.bin`,
            ...spec.proxy
          }
        : { status, progress: status === 'running' ? 0.5 : 0, ...spec.proxy };
    return {
      id,
      media,
      proxy,
      offsetFrames: spec.offsetFrames ?? opts.offsets?.[i] ?? 0,
      ...(spec.syncConfidence !== undefined ? { syncConfidence: spec.syncConfidence } : {})
    };
  });

  return {
    version: 1,
    name: opts.name ?? 'Test',
    fps,
    angles,
    cuts: opts.cuts ?? (angles.length > 0 ? [{ frame: 0, angle: angles[0].id }] : []),
    syncLocked: opts.syncLocked ?? false
  };
}
