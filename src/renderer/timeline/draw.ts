// Canvas 2D drawing of the timeline. Two layers: the static one (ruler, montage, camera
// tracks) is redrawn only when the project / view change; the overlay (playhead) every frame.

import type { Angle, AngleId, Clip, Project } from '../../shared/types';
import { toSegments } from '../../shared/edit/cuts';
import { syncBadge } from '../../shared/edit/clips';
import { CONCORDANCE_WINDOW_S } from '../../shared/sync/concordance';
import { framesToTimecode } from '../../shared/time';
import { ANGLE_COLORS, COLORS } from '../theme';
import { concordanceAt, concordanceLevel, frameToX, peakRange, peakWindowAt, tickStep, xToFramePos, type View } from './geometry';

export const RULER_H = 22;
export const MONTAGE_H = 30;
export const TRACK_H = 40;
export const GAP = 4;

export type Row = { kind: 'ruler' } | { kind: 'montage' } | { kind: 'cam'; angle: Angle };

/** Top y of each row kind (CSS px). Camera rows follow the montage row, in angle order. */
export function rowTop(kind: 'ruler' | 'montage' | number): number {
  if (kind === 'ruler') return 0;
  if (kind === 'montage') return RULER_H + GAP;
  return RULER_H + GAP + MONTAGE_H + GAP + kind * (TRACK_H + GAP);
}

export function rowAt(y: number, angles: Angle[]): Row | null {
  if (y < RULER_H) return { kind: 'ruler' };
  const m = rowTop('montage');
  if (y >= m && y < m + MONTAGE_H) return { kind: 'montage' };
  for (let i = 0; i < angles.length; i++) {
    const t = rowTop(i);
    if (y >= t && y < t + TRACK_H) return { kind: 'cam', angle: angles[i] };
  }
  return null;
}

export interface StaticModel {
  project: Project;
  duration: number;
  selection: number | null;
  view: View;
  width: number;
  height: number;
  peaksFor(path: string): Int16Array | null;
  /** Camera row highlighted while files are dragged over it (drop = add to this camera). */
  dropAngle?: AngleId | null;
  /** Sound concordance per clip id (store `concordance`). */
  concordance?: Record<string, (number | null)[]>;
}

/** Clickable badge at the start of a clip ("Son · 97 %"...), in CSS px of the canvas. */
export interface Badge {
  clipId: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Height of the concordance band at the top of each clip. */
export const BAND_H = 5;
const BADGE_H = 16;

const LEVEL_COLORS = { ok: COLORS.ok, warn: COLORS.warn, bad: COLORS.danger } as const;

let hatch: CanvasPattern | null | undefined;
/** Diagonal grey hatching (no other camera films here). */
function hatchPattern(ctx: CanvasRenderingContext2D): CanvasPattern | string {
  if (hatch === undefined) {
    hatch = null;
    try {
      const c = document.createElement('canvas');
      c.width = 4;
      c.height = 4;
      const g = c.getContext('2d')!;
      g.fillStyle = COLORS.surface2;
      g.fillRect(0, 0, 4, 4);
      g.fillStyle = COLORS.none;
      for (let i = 0; i < 4; i++) g.fillRect(i, 3 - i, 1, 1);
      g.fillRect(0, 0, 1, 1);
      hatch = ctx.createPattern(c, 'repeat');
    } catch {
      hatch = null;
    }
  }
  return hatch ?? COLORS.none;
}

/** The concordance band of a clip, aggregated per pixel (readable when zoomed out). */
function drawBand(ctx: CanvasRenderingContext2D, m: StaticModel, c: Clip, top: number, x0: number, x1: number): void {
  const values = m.concordance?.[c.id];
  if (!values || values.length === 0) return;
  const v = m.view;
  const winFrames = (CONCORDANCE_WINDOW_S * m.project.fps.num) / m.project.fps.den;
  let runStart = Math.floor(x0);
  let runStyle: string | CanvasPattern | null = null;
  const flush = (x: number) => {
    if (runStyle !== null && x > runStart) {
      ctx.fillStyle = runStyle;
      ctx.fillRect(runStart, top, x - runStart, BAND_H);
    }
  };
  for (let x = Math.floor(x0); x < x1; x++) {
    const f0 = xToFramePos(x, v) - c.offsetFrames;
    const f1 = xToFramePos(x + 1, v) - c.offsetFrames;
    const val = concordanceAt(values, Math.floor(f0 / winFrames), Math.ceil(f1 / winFrames));
    const level = val === undefined ? null : concordanceLevel(val);
    const style = level === null ? null : level === 'none' ? hatchPattern(ctx) : LEVEL_COLORS[level];
    if (style !== runStyle) {
      flush(x);
      runStart = x;
      runStyle = style;
    }
  }
  flush(Math.ceil(x1));
}

const MONO = '10px ui-monospace, Consolas, monospace';
const SANS = '11px system-ui, "Segoe UI", sans-serif';

function drawRuler(ctx: CanvasRenderingContext2D, m: StaticModel): void {
  const { view: v, width: w, project } = m;
  ctx.fillStyle = COLORS.surface;
  ctx.fillRect(0, 0, w, RULER_H);
  const step = tickStep(v.ppf, project.fps);
  const minor = step % 5 === 0 && (step / 5) * v.ppf >= 8 ? step / 5 : step;
  const first = Math.ceil(v.scroll / minor) * minor;
  ctx.fillStyle = COLORS.textDim;
  ctx.font = MONO;
  ctx.textBaseline = 'top';
  for (let f = first; frameToX(f, v) < w; f += minor) {
    const x = Math.round(frameToX(f, v)) + 0.5;
    const major = f % step === 0;
    ctx.fillRect(x - 0.5, major ? 0 : RULER_H - 5, 1, major ? RULER_H : 5);
    if (major) ctx.fillText(framesToTimecode(f, project.fps), x + 3, 3);
  }
  // Project end
  const xe = frameToX(m.duration, v);
  if (xe >= 0 && xe < w) {
    ctx.fillStyle = COLORS.border;
    ctx.fillRect(xe, 0, w - xe, RULER_H);
  }
}

function drawMontage(ctx: CanvasRenderingContext2D, m: StaticModel): void {
  const { view: v, width: w } = m;
  const top = rowTop('montage');
  ctx.fillStyle = COLORS.surface;
  ctx.fillRect(0, top, w, MONTAGE_H);
  ctx.font = `600 ${SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const seg of toSegments(m.project.cuts, m.duration)) {
    const x0 = Math.max(0, frameToX(seg.start, v));
    const x1 = Math.min(w, frameToX(seg.end, v));
    if (x1 <= 0 || x0 >= w) continue;
    const selected = seg.index === m.selection;
    ctx.globalAlpha = selected ? 1 : 0.72;
    ctx.fillStyle = ANGLE_COLORS[seg.angle];
    ctx.fillRect(x0, top, x1 - x0, MONTAGE_H);
    ctx.globalAlpha = 1;
    if (selected) {
      ctx.strokeStyle = COLORS.text;
      ctx.lineWidth = 2;
      ctx.strokeRect(x0 + 1, top + 1, x1 - x0 - 2, MONTAGE_H - 2);
    }
    if (seg.index > 0) {
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(Math.round(frameToX(seg.start, v)) - 1, top, 2, MONTAGE_H);
    }
    if (x1 - x0 > 16) {
      ctx.fillStyle = COLORS.bg;
      ctx.fillText(String(seg.angle), (x0 + x1) / 2, top + MONTAGE_H / 2 + 1);
    }
  }
  ctx.textAlign = 'start';
}

function proxyLabel(c: Clip): string | null {
  const p = c.proxy;
  if (p.status === 'error') return 'Vidéo indisponible';
  if (p.status === 'ready') return null;
  if (p.status === 'running') return `Préparation ${Math.round(p.progress * 100)} %`;
  return 'En attente…';
}

/** "C0001.MP4" from a path. */
function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function drawClip(ctx: CanvasRenderingContext2D, m: StaticModel, a: Angle, c: Clip, top: number, badges: Badge[]): void {
  const { view: v, width: w, project } = m;
  const color = ANGLE_COLORS[a.id];
  const start = c.offsetFrames;
  const end = c.offsetFrames + c.media.durationFrames;
  const x0 = Math.max(0, frameToX(start, v));
  const x1 = Math.min(w, frameToX(end, v));
  if (x1 <= 0 || x0 >= w) return;

  ctx.globalAlpha = 0.16;
  ctx.fillStyle = color;
  ctx.fillRect(x0, top, x1 - x0, TRACK_H);
  ctx.globalAlpha = 1;

  const peaks = c.proxy.peaksPath ? m.peaksFor(c.proxy.peaksPath) : null;
  if (peaks) {
    const mid = top + TRACK_H / 2;
    const hh = TRACK_H / 2 - 3;
    ctx.fillStyle = color;
    for (let x = Math.floor(x0); x < x1; x++) {
      const c0 = xToFramePos(x, v) - start;
      const c1 = xToFramePos(x + 1, v) - start;
      const r = peakRange(peaks, peakWindowAt(c0, project.fps), peakWindowAt(c1, project.fps));
      if (!r) continue;
      const yTop = mid - r[1] * hh;
      ctx.fillRect(x, yTop, 1, Math.max(1, mid - r[0] * hh - yTop));
    }
  }

  // Clip edges
  ctx.fillStyle = color;
  if (frameToX(start, v) >= 0) ctx.fillRect(x0, top, 2, TRACK_H);
  if (frameToX(end, v) <= w) ctx.fillRect(x1 - 2, top, 2, TRACK_H);

  drawBand(ctx, m, c, top, x0, x1);

  // Below the band, clipped to the block: the sync badge (clickable), the file name (when the
  // camera has several clips), the preparation state.
  const mid = top + BAND_H + (TRACK_H - BAND_H) / 2;
  const badge = syncBadge(c);
  const texts: { text: string; color: string }[] = [];
  if (a.clips.length > 1) texts.push({ text: fileName(c.media.path), color: COLORS.text });
  const label = proxyLabel(c);
  if (label) texts.push({ text: label, color: c.proxy.status === 'error' ? COLORS.danger : COLORS.textDim });
  if ((texts.length === 0 && !badge) || x1 - x0 < 24) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 + 4, top, x1 - x0 - 8, TRACK_H);
  ctx.clip();
  ctx.font = SANS;
  ctx.textBaseline = 'middle';
  let x = x0 + 8;
  if (badge) {
    const tw = ctx.measureText(badge).width;
    const bw = tw + 12;
    const by = mid - BADGE_H / 2;
    ctx.fillStyle = 'rgba(17, 17, 17, 0.85)';
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect?.(x - 2 + 0.5, by + 0.5, bw - 1, BADGE_H - 1, 8);
    ctx.fill();
    ctx.stroke();
    const source = c.sync?.source;
    ctx.fillStyle = badge === 'Incertain' ? COLORS.warn : source === 'son' ? COLORS.text : COLORS.textDim;
    ctx.fillText(badge, x + 4, mid + 0.5);
    // Clickable only where it is visible.
    const right = Math.min(x - 2 + bw, x1 - 4);
    if (right - (x - 2) >= 12) badges.push({ clipId: c.id, label: badge, x: x - 2, y: by, w: right - (x - 2), h: BADGE_H });
    x += bw + 8;
  }
  for (const t of texts) {
    const tw = ctx.measureText(t.text).width;
    ctx.fillStyle = 'rgba(17, 17, 17, 0.75)';
    ctx.fillRect(x - 3, mid - 8, tw + 6, 16);
    ctx.fillStyle = t.color;
    ctx.fillText(t.text, x, mid);
    x += tw + 12;
  }
  ctx.restore();
}

function drawCam(ctx: CanvasRenderingContext2D, m: StaticModel, a: Angle, index: number, badges: Badge[]): void {
  const top = rowTop(index);
  ctx.fillStyle = COLORS.surface;
  ctx.fillRect(0, top, m.width, TRACK_H);
  for (const c of a.clips) drawClip(ctx, m, a, c, top, badges);
  if (m.dropAngle === a.id) {
    ctx.strokeStyle = ANGLE_COLORS[a.id];
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(1, top + 1, m.width - 2, TRACK_H - 2);
    ctx.setLineDash([]);
  }
}

/** Draws the static layer; returns the clickable sync badges. */
export function drawStatic(ctx: CanvasRenderingContext2D, m: StaticModel): Badge[] {
  ctx.clearRect(0, 0, m.width, m.height);
  drawRuler(ctx, m);
  drawMontage(ctx, m);
  const badges: Badge[] = [];
  m.project.angles.forEach((a, i) => drawCam(ctx, m, a, i, badges));
  return badges;
}

/** The badge under (x, y), if any. */
export function badgeAt(badges: Badge[], x: number, y: number): Badge | null {
  return badges.find((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) ?? null;
}

export function drawPlayhead(ctx: CanvasRenderingContext2D, frame: number, v: View, w: number, h: number): void {
  ctx.clearRect(0, 0, w, h);
  const x = Math.round(frameToX(frame, v)) + 0.5;
  if (x < -6 || x > w + 6) return;
  ctx.fillStyle = COLORS.text;
  ctx.fillRect(x - 0.5, 0, 1, h);
  ctx.beginPath();
  ctx.moveTo(x - 5, 0);
  ctx.lineTo(x + 5, 0);
  ctx.lineTo(x, 7);
  ctx.closePath();
  ctx.fill();
}
