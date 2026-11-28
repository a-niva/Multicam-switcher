// Local sound concordance of a placed clip (pure; runs in the sync Web Worker).
//
// The clip is cut into CONCORDANCE_WINDOW_S windows. For each window, its sound is compared with
// the sound of every clip of ANOTHER camera covering it, at the current positions: normalized
// correlation at lags within ±CONCORDANCE_TOLERANCE_S plus half a frame (positions are whole
// frames), against the spread of the correlation at farther lags (up to ±CONCORDANCE_SEARCH_S).
// Value 0..1 per window (best partner), or null when no other camera films it, or one of the two
// is silent. Signals are decimated to DECIMATED_RATE and pre-emphasized first (decimate()).

import type { Rational } from '../types';
import { crossCorrelate, prefixEnergy } from './correlate';

export const CONCORDANCE_WINDOW_S = 2;
export const CONCORDANCE_TOLERANCE_S = 0.005;
export const CONCORDANCE_SEARCH_S = 0.3;
export const DECIMATED_RATE = 2000;
/** Below this RMS (pre-emphasized 16-bit units) a window counts as silent. */
const SILENCE_RMS = 4;
/** Lags closer than this to the tolerance zone are left out of the noise estimate (s). */
const GUARD_S = 0.02;

/** Box-average decimation of sync.pcm to DECIMATED_RATE, then pre-emphasis. */
export function decimate(pcm: Int16Array, sampleRate: number): Float32Array {
  const f = Math.max(1, Math.round(sampleRate / DECIMATED_RATE));
  const n = Math.floor(pcm.length / f);
  const out = new Float32Array(n);
  let prev = 0;
  for (let t = 0; t < n; t++) {
    let s = 0;
    for (let i = 0; i < f; i++) s += pcm[t * f + i];
    const v = s / f;
    out[t] = v - 0.9 * prev;
    prev = v;
  }
  return out;
}

export interface ConcordanceClip {
  id: string;
  angle: number;
  offsetFrames: number;
  durationFrames: number;
}

/** Value 0..1 from the peak / noise ratio (unrelated sound gives about 3). */
function valueFromZ(z: number): number {
  return Math.min(1, Math.max(0, (z - 3.5) / 5));
}

/**
 * Concordance windows of `clip` against the clips of the other cameras. `signal(id)` returns the
 * decimated signal of a clip (decimate()), or null without sound.
 */
export function concordanceFor(
  clip: ConcordanceClip,
  all: ConcordanceClip[],
  signal: (id: string) => Float32Array | null,
  fps: Rational
): (number | null)[] {
  const r = DECIMATED_RATE;
  const spf = (r * fps.den) / fps.num; // decimated samples per frame
  const W = Math.round(CONCORDANCE_WINDOW_S * r);
  const count = Math.max(0, Math.ceil((clip.durationFrames * spf) / W));
  const out: (number | null)[] = new Array(count).fill(null);
  const x = signal(clip.id);
  if (!x) return out;
  const partners = all
    .filter((o) => o.id !== clip.id && o.angle !== clip.angle)
    .map((o) => ({ o, y: signal(o.id) }))
    .filter((p): p is { o: ConcordanceClip; y: Float32Array } => !!p.y);
  const tol = Math.ceil(CONCORDANCE_TOLERANCE_S * r + spf / 2);
  const M = Math.round(CONCORDANCE_SEARCH_S * r);
  const guard = tol + Math.round(GUARD_S * r);
  for (let w = 0; w < count; w++) {
    const i0 = w * W;
    const i1 = Math.min(x.length, i0 + W);
    if (i1 - i0 < W / 2) continue;
    let best: number | null = null;
    for (const { o, y } of partners) {
      // x[i] and y[j] play at the same time when j = i + (x.offset - y.offset) * spf.
      const d = Math.round((clip.offsetFrames - o.offsetFrames) * spf);
      const a = Math.max(i0, -d);
      const b = Math.min(i1, y.length - d, Math.round(o.durationFrames * spf) - d);
      if (b - a < W / 2) continue;
      const seg = x.subarray(a, b);
      let e = 0;
      for (let i = 0; i < seg.length; i++) e += seg[i] * seg[i];
      if (Math.sqrt(e / seg.length) < SILENCE_RMS) continue;
      const ys = new Float32Array(seg.length + 2 * M);
      for (let k = 0; k < ys.length; k++) {
        const j = a + d - M + k;
        ys[k] = j >= 0 && j < y.length ? y[j] : 0;
      }
      let ey0 = 0;
      for (let k = M; k < M + seg.length; k++) ey0 += ys[k] * ys[k];
      if (Math.sqrt(ey0 / seg.length) < SILENCE_RMS) continue;
      const raw = crossCorrelate(ys, seg, 0, 2 * M);
      const ey = prefixEnergy(ys);
      let peak = 0;
      let sq = 0;
      let n = 0;
      for (let k = 0; k < raw.length; k++) {
        const en = e * (ey[k + seg.length] - ey[k]);
        const rho = en > 0 ? Math.abs(raw[k]) / Math.sqrt(en) : 0;
        const lag = Math.abs(k - M);
        if (lag <= tol) peak = Math.max(peak, rho);
        else if (lag > guard) {
          sq += rho * rho;
          n++;
        }
      }
      const noise = n > 0 ? Math.sqrt(sq / n) : 0;
      const v = valueFromZ(noise > 0 ? peak / noise : peak > 0 ? 100 : 0);
      best = best === null ? v : Math.max(best, v);
    }
    out[w] = best === null ? null : Math.round(best * 100) / 100;
  }
  return out;
}
