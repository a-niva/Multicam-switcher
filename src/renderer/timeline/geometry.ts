// Pure timeline geometry: pixel <-> frame, zoom, hit-testing, snapping, ruler ticks, peaks.
// No DOM, no store: everything here is unit-tested (geometry.test.ts).

import type { Cut, Rational } from '../../shared/types';
import { PEAKS_WINDOW_MS } from '../../shared/ipc';
import { timebase } from '../../shared/time';

/** Horizontal view: `scroll` = frame at the left edge (may be fractional), `ppf` = CSS px per frame. */
export interface View {
  scroll: number;
  ppf: number;
}

export const MAX_PPF = 24;

/** X (CSS px, relative to the track area) of the left edge of `frame`. */
export function frameToX(frame: number, v: View): number {
  return (frame - v.scroll) * v.ppf;
}

/** Fractional frame position under `x`. */
export function xToFramePos(x: number, v: View): number {
  return v.scroll + x / v.ppf;
}

/** Frame whose cell contains `x` (for seeking / clicking). */
export function xToFrame(x: number, v: View): number {
  return Math.floor(xToFramePos(x, v) + 1e-9);
}

/** Frame boundary nearest to `x` (for dragging edges / offsets). */
export function xToEdge(x: number, v: View): number {
  return Math.round(xToFramePos(x, v));
}

/** Smallest zoom: the whole range [start, end) fits in `width`. */
export function minPpf(start: number, end: number, width: number): number {
  const len = Math.max(1, end - start);
  return Math.min(MAX_PPF, Math.max(1e-6, width / len));
}

/** Scroll clamped so the view stays inside [start, end) (or pinned at start if it all fits). */
export function clampScroll(scroll: number, ppf: number, width: number, start: number, end: number): number {
  const visible = width / ppf;
  const max = Math.max(start, end - visible);
  return Math.min(max, Math.max(start, scroll));
}

/** Zoom by `factor` keeping the frame under `anchorX` fixed, then clamp. */
export function zoomAt(
  v: View,
  factor: number,
  anchorX: number,
  width: number,
  start: number,
  end: number
): View {
  const ppf = Math.min(MAX_PPF, Math.max(minPpf(start, end, width), v.ppf * factor));
  const anchor = xToFramePos(anchorX, v);
  const scroll = clampScroll(anchor - anchorX / ppf, ppf, width, start, end);
  return { scroll, ppf };
}

/** View showing the whole range. */
export function fitView(start: number, end: number, width: number): View {
  return { scroll: start, ppf: minPpf(start, end, width) };
}

/**
 * Cut whose edge (cuts[i].frame, i >= 1) is nearest to `x` within `tolPx`, or null.
 * Cut 0 is never returned (it cannot move).
 */
export function hitCutEdge(cuts: Cut[], x: number, v: View, tolPx = 5): number | null {
  let best: number | null = null;
  let bestDist = tolPx;
  for (let i = 1; i < cuts.length; i++) {
    const d = Math.abs(frameToX(cuts[i].frame, v) - x);
    if (d <= bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}

/** `frame` replaced by the nearest target closer than `thresholdPx` on screen, else unchanged. */
export function snapFrame(frame: number, targets: number[], ppf: number, thresholdPx = 6): number {
  let best = frame;
  let bestDist = thresholdPx;
  for (const t of targets) {
    const d = Math.abs(t - frame) * ppf;
    if (d <= bestDist) {
      best = t;
      bestDist = d;
    }
  }
  return best;
}

/** Labelled ruler tick spacing in frames: the smallest "nice" step at least `minPx` wide. */
export function tickStep(ppf: number, fps: Rational, minPx = 80): number {
  const b = timebase(fps);
  const steps = [1, 2, 5, 10, b, 2 * b, 5 * b, 10 * b, 15 * b, 30 * b];
  for (const m of [1, 2, 5, 10, 15, 30, 60]) steps.push(m * 60 * b);
  for (const s of steps.sort((a, c) => a - c)) if (s * ppf >= minPx) return s;
  return steps[steps.length - 1] * Math.ceil(minPx / (steps[steps.length - 1] * ppf));
}

/** Peaks window index (see PEAKS_WINDOW_MS) at clip-relative frame position `clipFrame`. */
export function peakWindowAt(clipFrame: number, fps: Rational): number {
  return Math.floor((clipFrame * fps.den * 1000) / (fps.num * PEAKS_WINDOW_MS));
}

/**
 * Concordance shown by one pixel covering windows [w0, w1) (at least w0): the mean of the known
 * values, null if most windows have no other camera, undefined outside the data.
 */
export function concordanceAt(values: (number | null)[], w0: number, w1: number): number | null | undefined {
  const a = Math.max(0, w0);
  const b = Math.min(values.length, Math.max(w1, w0 + 1));
  if (a >= b) return undefined;
  let sum = 0;
  let known = 0;
  for (let i = a; i < b; i++) {
    const v = values[i];
    if (v === null) continue;
    sum += v;
    known++;
  }
  return known * 2 < b - a ? null : sum / known;
}

/** Colour class of a concordance value: matches, weak, contradicts, nobody else films. */
export function concordanceLevel(v: number | null): 'ok' | 'warn' | 'bad' | 'none' {
  if (v === null) return 'none';
  return v >= 0.6 ? 'ok' : v >= 0.3 ? 'warn' : 'bad';
}

/**
 * [min, max] of peak windows [w0, w1) (at least window w0), clamped to the data, normalized to
 * [-1, 1]. Null if outside the data. At most ~`maxSamples` windows are read (strided).
 */
export function peakRange(peaks: Int16Array, w0: number, w1: number, maxSamples = 64): [number, number] | null {
  const n = peaks.length >> 1;
  const a = Math.max(0, w0);
  const b = Math.min(n, Math.max(w1, w0 + 1));
  if (a >= b) return null;
  const stride = Math.max(1, Math.floor((b - a) / maxSamples));
  let min = 0;
  let max = 0;
  for (let i = a; i < b; i += stride) {
    if (peaks[2 * i] < min) min = peaks[2 * i];
    if (peaks[2 * i + 1] > max) max = peaks[2 * i + 1];
  }
  return [min / 32767, max / 32767];
}
