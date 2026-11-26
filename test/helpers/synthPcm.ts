// Deterministic synthetic mono PCM for sync tests (in memory, Int16Array like sync.pcm).
//
// A shared "scene" signal s(j) is defined for EVERY integer sample j (no buffer, no edges):
// amplitude-modulated noise (100 ms blocks of random loudness) plus sparse sharp "claps".
// A call returns what a camera that started recording `offsetSamples` LATER would capture:
//     out[i] = gain * s(i + offsetSamples) + noise * n(i)       (then optional low-pass)
// which matches the correlate() sign convention: other[i] ≈ ref[i + lag], lag = offsetSamples.
// So:  ref = synthPcm({}); other = synthPcm({ offsetSamples: 296 })  ->  expected lag 296.

export interface SynthPcmOptions {
  /** Output length in samples. Default 160000 (20 s at 8 kHz). */
  lengthSamples?: number;
  /** Positive = this recording started later than the reference. Default 0. */
  offsetSamples?: number;
  /** Std-dev of independent white noise added, as a fraction of full scale (0..1). Default 0. */
  noise?: number;
  /** Linear gain on the scene signal. Default 1. */
  gain?: number;
  /** One-pole low-pass cutoff in Hz (applied last). Default: none. */
  lowpass?: number;
  /** Seed of the shared scene: same seed = same scene. Default 1. */
  seed?: number;
  /** Seed of the independent noise. Default derived from seed and offset. */
  noiseSeed?: number;
  /** Sample rate used by `lowpass` and block sizes. Default 8000. */
  sampleRate?: number;
}

/** 32-bit integer hash of (seed, i) -> [0, 1). */
function hash01(seed: number, i: number): number {
  let h = (Math.imul(i | 0, 0x9e3779b1) ^ Math.imul(seed | 0, 0x85ebca77)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h / 4294967296;
}

/** Scene value in [-1, 1] at absolute sample j. */
function scene(seed: number, j: number, sampleRate: number): number {
  const block = Math.floor(j / (sampleRate / 10)); // 100 ms
  const loud = 0.05 + 0.35 * hash01(seed + 1, block) ** 2;
  let v = loud * (2 * hash01(seed, j) - 1);
  // A clap starts in ~1 of 25 blocks: sharp burst decaying over ~20 ms.
  if (hash01(seed + 2, block) < 0.04) {
    const t = j - block * (sampleRate / 10);
    v += 0.6 * Math.exp(-t / (0.004 * sampleRate)) * (2 * hash01(seed + 3, j) - 1);
  }
  return Math.max(-1, Math.min(1, v));
}

export function synthPcm(opts: SynthPcmOptions = {}): Int16Array {
  const n = opts.lengthSamples ?? 160000;
  const offset = opts.offsetSamples ?? 0;
  const gain = opts.gain ?? 1;
  const noise = opts.noise ?? 0;
  const seed = opts.seed ?? 1;
  const sr = opts.sampleRate ?? 8000;
  const noiseSeed = opts.noiseSeed ?? (seed * 7919 + offset * 31 + 17);

  const f = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let v = gain * scene(seed, i + offset, sr);
    if (noise > 0) {
      // approx. gaussian: sum of 4 uniforms, std 1
      const g = (hash01(noiseSeed, 4 * i) + hash01(noiseSeed, 4 * i + 1) + hash01(noiseSeed, 4 * i + 2) + hash01(noiseSeed, 4 * i + 3) - 2) * Math.sqrt(3);
      v += noise * g;
    }
    f[i] = v;
  }
  if (opts.lowpass !== undefined) {
    const a = 1 - Math.exp((-2 * Math.PI * opts.lowpass) / sr);
    let y = 0;
    for (let i = 0; i < n; i++) {
      y += a * (f[i] - y);
      f[i] = y;
    }
  }
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
  return out;
}
