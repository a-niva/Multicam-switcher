// Timeline (PLAN §8): top bar (play, timecode, sync lock, zoom), then a label column (DOM)
// next to two stacked canvases: the static layer (ruler, montage, camera tracks) and the
// overlay (playhead). Redraws are batched on requestAnimationFrame; while playing only the
// overlay is redrawn (unless the view has to follow the playhead).
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { AngleId } from '../../shared/types';
import { framesToTimecode } from '../../shared/time';
import { segmentIndexAt } from '../../shared/edit/cuts';
import { SYNC_CONFIDENCE_THRESHOLD } from '../../shared/sync/correlate';
import { selectDuration, useStore, type Store } from '../store';
import { drawPlayhead, drawStatic, rowAt, rowTop, MONTAGE_H, TRACK_H } from './draw';
import {
  clampScroll,
  fitView,
  frameToX,
  hitCutEdge,
  snapFrame,
  xToEdge,
  xToFrame,
  zoomAt,
  type View
} from './geometry';
import { getPeaks } from './peaks';
import './timeline.css';

const LETTERS = ['A', 'B', 'C', 'D'];
const ZOOM_STEP = 1.5;

type Drag =
  | { kind: 'seek' }
  | { kind: 'edge'; index: number; moved: boolean }
  | { kind: 'offset'; id: AngleId; startX: number; startOffset: number; moved: boolean };

/** Range the view may scroll over: [min(0, earliest clip), project end). */
function rangeOf(s: Store): [number, number] {
  const angles = s.project?.angles ?? [];
  const start = Math.min(0, ...angles.map((a) => a.offsetFrames));
  return [start, Math.max(start + 1, selectDuration(s))];
}

export function Timeline() {
  const project = useStore((s) => s.project);
  const frame = useStore((s) => s.frame);
  const playing = useStore((s) => s.playing);
  const syncing = useStore((s) => s.syncing);
  const { togglePlay, lockSync, unlockSync, nudge, runAutoSync } = useStore.getState();
  const hasProject = project !== null;
  const [lockHint, setLockHint] = useState(false);

  const areaRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<View | null>(null);
  const size = useRef({ w: 0, h: 0 });
  const drag = useRef<Drag | null>(null);
  const redraw = useRef<(staticToo: boolean) => void>(() => undefined);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Rendering loop: draw on the next animation frame, only what is dirty.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    let raf = 0;
    let staticDirty = true;
    const draw = () => {
      raf = 0;
      const s = useStore.getState();
      const base = baseRef.current?.getContext('2d');
      const top = topRef.current?.getContext('2d');
      const { w, h } = size.current;
      if (!s.project || !base || !top || w === 0) return;
      if (!view.current) {
        const [a, b] = rangeOf(s);
        view.current = fitView(a, b, w);
      }
      const dpr = window.devicePixelRatio || 1;
      if (staticDirty) {
        staticDirty = false;
        base.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawStatic(base, {
          project: s.project,
          duration: selectDuration(s),
          selection: s.selection,
          view: view.current,
          width: w,
          height: h,
          peaksFor: (p) => getPeaks(p, () => schedule(true))
        });
      }
      top.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPlayhead(top, s.frame, view.current, w, h);
    };
    const schedule = (staticToo: boolean) => {
      if (staticToo) staticDirty = true;
      if (!raf) raf = requestAnimationFrame(draw);
    };
    redraw.current = schedule;

    const unsub = useStore.subscribe((s, prev) => {
      if (s.project !== prev.project && (!prev.project || s.project?.name !== prev.project.name)) view.current = null;
      // Refit when the timeline changes shape on its own: angles added, auto-sync finished.
      if ((prev.syncing && !s.syncing) || s.project?.angles.length !== prev.project?.angles.length) view.current = null;
      let staticToo = s.project !== prev.project || s.selection !== prev.selection;
      if (s.frame !== prev.frame && s.playing && view.current) {
        // Follow the playhead while playing: page to it when it leaves the view.
        const v = view.current;
        const x = frameToX(s.frame, v);
        const w = size.current.w;
        if (x < 0 || x > w) {
          const [a, b] = rangeOf(s);
          view.current = { ...v, scroll: clampScroll(s.frame - (0.1 * w) / v.ppf, v.ppf, w, a, b) };
          staticToo = true;
        }
      }
      if (staticToo || s.frame !== prev.frame) schedule(staticToo);
    });

    const ro = new ResizeObserver(() => {
      const w = area.clientWidth;
      const h = area.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      size.current = { w, h };
      for (const c of [baseRef.current, topRef.current]) {
        if (!c) continue;
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      if (view.current) {
        const [a, b] = rangeOf(useStore.getState());
        view.current = { ...view.current, scroll: clampScroll(view.current.scroll, view.current.ppf, w, a, b) };
      }
      schedule(true);
    });
    ro.observe(area);

    // Wheel: Ctrl = zoom around the mouse, otherwise horizontal scroll. Non-passive to preventDefault.
    const onWheel = (e: WheelEvent) => {
      const v = view.current;
      if (!v) return;
      e.preventDefault();
      const [a, b] = rangeOf(useStore.getState());
      const w = size.current.w;
      if (e.ctrlKey) {
        const x = e.clientX - area.getBoundingClientRect().left;
        view.current = zoomAt(v, Math.exp(-e.deltaY * 0.002), x, w, a, b);
      } else {
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        view.current = { ...v, scroll: clampScroll(v.scroll + d / v.ppf, v.ppf, w, a, b) };
      }
      schedule(true);
    };
    area.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      unsub();
      ro.disconnect();
      area.removeEventListener('wheel', onWheel);
      clearTimeout(hintTimer.current);
    };
  }, [hasProject]);

  if (!project) return null;

  const zoomButton = (factor: number) => {
    const v = view.current;
    if (!v) return;
    const s = useStore.getState();
    const [a, b] = rangeOf(s);
    const w = size.current.w;
    const xp = frameToX(s.frame, v);
    view.current = zoomAt(v, factor, xp >= 0 && xp <= w ? xp : w / 2, w, a, b);
    redraw.current(true);
  };

  const showLockHint = () => {
    setLockHint(true);
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setLockHint(false), 1800);
  };

  const localPos = (e: ReactPointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const v = view.current;
    const s = useStore.getState();
    if (!v || !s.project || e.button !== 0) return;
    const { x, y } = localPos(e);
    const row = rowAt(y, s.project.angles);
    if (!row) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (row.kind === 'ruler') {
      drag.current = { kind: 'seek' };
      s.seek(xToFrame(x, v));
    } else if (row.kind === 'montage') {
      const edge = hitCutEdge(s.project.cuts, x, v);
      if (edge !== null) {
        drag.current = { kind: 'edge', index: edge, moved: false };
        return;
      }
      const f = xToFrame(x, v);
      s.select(f >= 0 && f < selectDuration(s) ? segmentIndexAt(s.project.cuts, f) : null);
    } else {
      const a = row.angle;
      const f = xToFrame(x, v);
      if (f < a.offsetFrames || f >= a.offsetFrames + a.media.durationFrames) return;
      if (s.project.syncLocked) {
        showLockHint();
        return;
      }
      drag.current = { kind: 'offset', id: a.id, startX: x, startOffset: a.offsetFrames, moved: false };
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const v = view.current;
    const s = useStore.getState();
    if (!v || !s.project) return;
    const { x, y } = localPos(e);
    const d = drag.current;
    if (!d) {
      const row = rowAt(y, s.project.angles);
      let cursor = 'default';
      if (row?.kind === 'ruler') cursor = 'pointer';
      else if (row?.kind === 'montage') cursor = hitCutEdge(s.project.cuts, x, v) !== null ? 'ew-resize' : 'pointer';
      else if (row?.kind === 'cam' && !s.project.syncLocked) {
        const f = xToFrame(x, v);
        if (f >= row.angle.offsetFrames && f < row.angle.offsetFrames + row.angle.media.durationFrames) cursor = 'grab';
      }
      e.currentTarget.style.cursor = cursor;
      return;
    }
    if (d.kind === 'seek') {
      s.seek(xToFrame(x, v));
    } else if (d.kind === 'edge') {
      if (!d.moved) {
        s.checkpoint();
        d.moved = true;
      }
      s.moveCutEdge(d.index, snapFrame(xToEdge(x, v), [s.frame], v.ppf), { record: false });
    } else {
      const delta = Math.round((x - d.startX) / v.ppf);
      if (!d.moved && delta === 0) return;
      if (!d.moved) {
        s.checkpoint();
        d.moved = true;
        e.currentTarget.style.cursor = 'grabbing';
      }
      s.setOffset(d.id, d.startOffset + delta, { record: false });
    }
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const locked = project.syncLocked;
  return (
    <div className="tl">
      <div className="tl-bar">
        <button className="tl-play" onMouseDown={(e) => e.preventDefault()} onClick={togglePlay}>
          {playing ? '❚❚' : '▶'}
        </button>
        <span className="mono tl-tc">{framesToTimecode(frame, project.fps)}</span>
        <button
          className={`tl-lock${locked ? ' on' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={locked ? unlockSync : lockSync}
          title={locked ? 'Cliquer pour libérer les pistes caméra' : 'Cliquer pour figer les pistes caméra'}
        >
          {locked ? 'Synchro verrouillée' : 'Synchro déverrouillée'}
        </button>
        {lockHint && <span className="dim">Déverrouillez la synchro pour décaler une piste.</span>}
        {syncing ? (
          <span className="dim">Synchronisation…</span>
        ) : (
          !locked &&
          project.angles.filter((a) => a.media.hasAudio).length > 1 && (
            <button onMouseDown={(e) => e.preventDefault()} onClick={() => void runAutoSync()}>
              Resynchroniser
            </button>
          )
        )}
        <span className="tl-spacer" />
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => zoomButton(1 / ZOOM_STEP)} title="Dézoomer (Ctrl+molette)">
          −
        </button>
        <span className="dim">zoom</span>
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => zoomButton(ZOOM_STEP)} title="Zoomer (Ctrl+molette)">
          +
        </button>
      </div>
      <div className="tl-body">
        <div className="tl-labels">
          <div className="tl-label" style={{ top: rowTop('montage'), height: MONTAGE_H }}>
            Montage
          </div>
          {project.angles.map((a, i) => (
            <div key={a.id} className="tl-label" data-angle={a.id} style={{ top: rowTop(i), height: TRACK_H }}>
              <span className="tl-swatch" />
              <span className="tl-name">
                {a.id} Cam {LETTERS[a.id - 1]}
              </span>
              <button
                className="tl-nudge"
                disabled={locked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => nudge(a.id, -1)}
                title="Décaler d'une image vers la gauche"
              >
                ‹
              </button>
              <button
                className="tl-nudge"
                disabled={locked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => nudge(a.id, 1)}
                title="Décaler d'une image vers la droite"
              >
                ›
              </button>
            </div>
          ))}
        </div>
        <div className="tl-area" ref={areaRef}>
          <canvas className="tl-canvas" ref={baseRef} />
          <canvas
            className="tl-canvas"
            ref={topRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />
          {project.angles.map((a, i) =>
            a.syncConfidence !== undefined && a.syncConfidence < SYNC_CONFIDENCE_THRESHOLD ? (
              <div key={a.id} className="tl-uncertain" style={{ top: rowTop(i), height: TRACK_H }}>
                <span>synchro incertaine</span>
              </div>
            ) : null
          )}
        </div>
      </div>
    </div>
  );
}
