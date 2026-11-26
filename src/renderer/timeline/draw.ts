// Canvas 2D drawing of the timeline. Two layers: the static one (ruler, montage, camera
// tracks) is redrawn only when the project / view change; the overlay (playhead) every frame.

import type { Angle, AngleId, Clip, Project } from '../../shared/types';
import { toSegments } from '../../shared/edit/cuts';
import { isUncertain } from '../../shared/edit/clips';
import { framesToTimecode } from '../../shared/time';
import { ANGLE_COLORS, COLORS } from '../theme';
import { frameToX, peakRange, peakWindowAt, tickStep, xToFramePos, type View } from './geometry';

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

function drawClip(ctx: CanvasRenderingContext2D, m: StaticModel, a: Angle, c: Clip, top: number): void {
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

  // Texts, clipped to the block: file name (when the camera has several clips), state, "synchro incertaine".
  const texts: { text: string; color: string }[] = [];
  if (a.clips.length > 1) texts.push({ text: fileName(c.media.path), color: COLORS.text });
  const label = proxyLabel(c);
  if (label) texts.push({ text: label, color: c.proxy.status === 'error' ? COLORS.danger : COLORS.textDim });
  if (isUncertain(c)) texts.push({ text: 'synchro incertaine', color: COLORS.text });
  if (texts.length === 0 || x1 - x0 < 24) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 + 4, top, x1 - x0 - 8, TRACK_H);
  ctx.clip();
  ctx.font = SANS;
  ctx.textBaseline = 'middle';
  let x = x0 + 8;
  for (const t of texts) {
    const tw = ctx.measureText(t.text).width;
    ctx.fillStyle = 'rgba(17, 17, 17, 0.75)';
    ctx.fillRect(x - 3, top + TRACK_H / 2 - 8, tw + 6, 16);
    ctx.fillStyle = t.color;
    ctx.fillText(t.text, x, top + TRACK_H / 2);
    x += tw + 12;
  }
  ctx.restore();
}

function drawCam(ctx: CanvasRenderingContext2D, m: StaticModel, a: Angle, index: number): void {
  const top = rowTop(index);
  ctx.fillStyle = COLORS.surface;
  ctx.fillRect(0, top, m.width, TRACK_H);
  for (const c of a.clips) drawClip(ctx, m, a, c, top);
  if (m.dropAngle === a.id) {
    ctx.strokeStyle = ANGLE_COLORS[a.id];
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(1, top + 1, m.width - 2, TRACK_H - 2);
    ctx.setLineDash([]);
  }
}

export function drawStatic(ctx: CanvasRenderingContext2D, m: StaticModel): void {
  ctx.clearRect(0, 0, m.width, m.height);
  drawRuler(ctx, m);
  drawMontage(ctx, m);
  m.project.angles.forEach((a, i) => drawCam(ctx, m, a, i));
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
