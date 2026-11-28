// Timeline (PLAN §8): top bar (play, timecode, sync lock, zoom), then a label column (DOM)
// next to two stacked canvases: the static layer (ruler, montage, camera tracks) and the
// overlay (playhead). Redraws are batched on requestAnimationFrame; while playing only the
// overlay is redrawn (unless the view has to follow the playhead).
import {
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import type { AngleId } from '../../shared/types';
import { ANGLE_IDS } from '../../shared/types';
import { framesToTimecode } from '../../shared/time';
import { segmentIndexAt, toSegments } from '../../shared/edit/cuts';
import { allClips, clipAt, findClip } from '../../shared/project';
import { selectDuration, useStore, type Store } from '../store';
import { badgeAt, drawPlayhead, drawStatic, rowAt, rowTop, MONTAGE_H, TRACK_H, type Badge } from './draw';
import { LOCK_HINT, SyncPanel } from './SyncPanel';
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
import { CutIcon, DeleteIcon, LockIcon, PauseIcon, PlayIcon, RedoIcon, ResyncIcon, UndoIcon, ZoomIcon } from './icons';
import './timeline.css';

const LETTERS = ['A', 'B', 'C', 'D'];
const ZOOM_STEP = 1.5;

type Drag =
  | { kind: 'seek' }
  | { kind: 'edge'; index: number; moved: boolean }
  | { kind: 'offset'; clipId: string; startX: number; startOffset: number; moved: boolean };

type Menu =
  | { kind: 'plan'; x: number; y: number; index: number; frame: number }
  | { kind: 'clip'; x: number; y: number; clipId: string }
  | { kind: 'sync'; x: number; y: number; clipId: string };

/** Range the view may scroll over: [min(0, earliest clip), project end). */
function rangeOf(s: Store): [number, number] {
  const clips = s.project ? allClips(s.project) : [];
  const start = Math.min(0, ...clips.map((c) => c.offsetFrames));
  return [start, Math.max(start + 1, selectDuration(s))];
}

export function Timeline() {
  const project = useStore((s) => s.project);
  const frame = useStore((s) => s.frame);
  const playing = useStore((s) => s.playing);
  const syncing = useStore((s) => s.syncing);
  const syncProgress = useStore((s) => s.syncProgress);
  const selection = useStore((s) => s.selection);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const { togglePlay, lockSync, unlockSync, nudge, runAutoSync, split, removeSelected, undo, redo } = useStore.getState();
  const hasProject = project !== null;
  const [lockHint, setLockHint] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dropAngle, setDropAngle] = useState<AngleId | null>(null);
  const dropRef = useRef<AngleId | null>(null);

  // The plan menu closes on any click outside it, Escape, scroll or window blur.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onDown = (e: Event) => {
      if (!(e.target as HTMLElement).closest?.('.tl-menu')) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  const areaRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<View | null>(null);
  const size = useRef({ w: 0, h: 0 });
  const drag = useRef<Drag | null>(null);
  const badges = useRef<Badge[]>([]);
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
        badges.current = drawStatic(base, {
          project: s.project,
          duration: selectDuration(s),
          selection: s.selection,
          view: view.current,
          width: w,
          height: h,
          peaksFor: (p) => getPeaks(p, () => schedule(true)),
          dropAngle: dropRef.current,
          concordance: s.concordance
        });
        // Read by scripts/e2e-fixtures.mjs (the badges are drawn, not DOM elements).
        if (topRef.current) topRef.current.dataset.badges = JSON.stringify(badges.current);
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
      // Refit when the timeline changes shape on its own: clips added, auto-sync finished.
      const count = (q: Store) => (q.project ? allClips(q.project).length : 0);
      if ((prev.syncing && !s.syncing) || count(s) !== count(prev)) view.current = null;
      let staticToo = s.project !== prev.project || s.selection !== prev.selection || s.concordance !== prev.concordance;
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
    const badge = badgeAt(badges.current, x, y);
    if (badge) {
      setMenu({ kind: 'sync', x: e.clientX, y: e.clientY, clipId: badge.clipId });
      return;
    }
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
      const clip = clipAt(row.angle, xToFrame(x, v));
      if (!clip) return;
      if (s.project.syncLocked) {
        showLockHint();
        return;
      }
      drag.current = { kind: 'offset', clipId: clip.id, startX: x, startOffset: clip.offsetFrames, moved: false };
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
      if (badgeAt(badges.current, x, y)) cursor = 'pointer';
      else if (row?.kind === 'ruler') cursor = 'pointer';
      else if (row?.kind === 'montage') cursor = hitCutEdge(s.project.cuts, x, v) !== null ? 'ew-resize' : 'pointer';
      else if (row?.kind === 'cam' && !s.project.syncLocked && clipAt(row.angle, xToFrame(x, v))) cursor = 'grab';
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
      s.setClipOffset(d.clipId, d.startOffset + delta, { record: false });
    }
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  // Right click on a plan: select it and open its menu. On a camera clip: the clip menu.
  const onContextMenu = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const v = view.current;
    const s = useStore.getState();
    if (!v || !s.project) return;
    const r = e.currentTarget.getBoundingClientRect();
    const row = rowAt(e.clientY - r.top, s.project.angles);
    const f = xToFrame(e.clientX - r.left, v);
    if (row?.kind === 'cam') {
      const clip = clipAt(row.angle, f);
      if (clip) setMenu({ kind: 'clip', x: e.clientX, y: e.clientY, clipId: clip.id });
      return;
    }
    if (row?.kind !== 'montage' || f < 0 || f >= selectDuration(s)) return;
    const index = segmentIndexAt(s.project.cuts, f);
    s.select(index);
    setMenu({ kind: 'plan', x: e.clientX, y: e.clientY, index, frame: f });
  };

  // Files dropped on a camera track (its row or its label) join that camera.
  const dropTarget = (e: ReactDragEvent): AngleId | null => {
    const s = useStore.getState();
    if (!s.project || !Array.from(e.dataTransfer.types).includes('Files')) return null;
    const label = (e.target as HTMLElement).closest?.('.tl-label[data-angle]') as HTMLElement | null;
    if (label) return Number(label.dataset.angle) as AngleId;
    const area = areaRef.current?.getBoundingClientRect();
    if (!area || e.clientX < area.left) return null;
    const row = rowAt(e.clientY - area.top, s.project.angles);
    return row?.kind === 'cam' ? row.angle.id : null;
  };
  const showDrop = (angle: AngleId | null) => {
    if (dropRef.current === angle) return;
    dropRef.current = angle;
    setDropAngle(angle);
    redraw.current(true);
  };
  const onDragOver = (e: ReactDragEvent) => {
    const angle = dropTarget(e);
    showDrop(angle);
    if (angle === null) return; // the window takes it (automatic grouping)
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: ReactDragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) showDrop(null);
  };
  const onDrop = (e: ReactDragEvent) => {
    const angle = dropTarget(e);
    showDrop(null);
    if (angle === null) return;
    e.preventDefault();
    e.stopPropagation();
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.api.system.getPathForFile(f))
      .filter(Boolean);
    void useStore.getState().addMedia(paths, { angle });
  };

  const noFocus = (e: ReactMouseEvent) => e.preventDefault();
  const locked = project.syncLocked;
  const segments = menu?.kind === 'plan' ? toSegments(project.cuts, selectDuration(useStore.getState())) : [];
  const menuSeg = menu?.kind === 'plan' ? segments.find((sg) => sg.index === menu.index) : undefined;
  const menuClip = menu?.kind === 'clip' ? findClip(project, menu.clipId) : null;
  return (
    <div className="tl">
      <div className="tl-bar">
        <button className="tl-icon tl-play" onMouseDown={noFocus} onClick={togglePlay} title={playing ? 'Pause (Espace)' : 'Lecture (Espace)'}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <span className="mono tl-tc">{framesToTimecode(frame, project.fps)}</span>
        <span className="tl-group">
          <button className="tl-icon" onMouseDown={noFocus} onClick={() => split()} title="Couper (C)">
            <CutIcon />
          </button>
          <button className="tl-icon" onMouseDown={noFocus} onClick={removeSelected} disabled={selection === null || project.cuts.length < 2} title="Supprimer le plan (Suppr)">
            <DeleteIcon />
          </button>
        </span>
        <span className="tl-group">
          <button className="tl-icon" onMouseDown={noFocus} onClick={undo} disabled={!canUndo} title="Annuler (Ctrl+Z)">
            <UndoIcon />
          </button>
          <button className="tl-icon" onMouseDown={noFocus} onClick={redo} disabled={!canRedo} title="Rétablir (Ctrl+Y)">
            <RedoIcon />
          </button>
        </span>
        <span className="tl-group">
          <button
            className={`tl-icon tl-lock${locked ? ' on' : ''}`}
            onMouseDown={noFocus}
            onClick={locked ? unlockSync : lockSync}
            title={locked ? 'Synchro verrouillée (cliquer pour pouvoir décaler les clips)' : 'Synchro libre (cliquer pour la verrouiller)'}
          >
            <LockIcon open={!locked} />
          </button>
          {!syncing && !locked && allClips(project).filter((c) => c.media.hasAudio).length > 1 && (
            <button className="tl-icon" onMouseDown={noFocus} onClick={() => void runAutoSync()} title="Resynchroniser par le son">
              <ResyncIcon />
            </button>
          )}
        </span>
        {lockHint && <span className="dim">{LOCK_HINT}</span>}
        {syncing && <span className="dim">Synchronisation… {syncProgress !== null ? `${Math.round(syncProgress * 100)} %` : ''}</span>}
        <span className="tl-spacer" />
        <button className="tl-icon" onMouseDown={noFocus} onClick={() => zoomButton(1 / ZOOM_STEP)} title="Dézoomer (Ctrl+molette)">
          <ZoomIcon plus={false} />
        </button>
        <button className="tl-icon" onMouseDown={noFocus} onClick={() => zoomButton(ZOOM_STEP)} title="Zoomer (Ctrl+molette)">
          <ZoomIcon plus />
        </button>
      </div>
      <div className="tl-body" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        <div className="tl-labels">
          <div className="tl-label" style={{ top: rowTop('montage'), height: MONTAGE_H }}>
            Montage
          </div>
          {project.angles.map((a, i) => (
            <div
              key={a.id}
              className={`tl-label${dropAngle === a.id ? ' drop' : ''}`}
              data-angle={a.id}
              style={{ top: rowTop(i), height: TRACK_H }}
            >
              <span className="tl-swatch" />
              <span className="tl-name">
                {a.id} Cam {LETTERS[a.id - 1]}
              </span>
              <button
                className="tl-nudge"
                disabled={locked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => nudge(a.id, -1)}
                title="Décaler toute la caméra d'une image vers la gauche"
              >
                ‹
              </button>
              <button
                className="tl-nudge"
                disabled={locked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => nudge(a.id, 1)}
                title="Décaler toute la caméra d'une image vers la droite"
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
            onContextMenu={onContextMenu}
          />
        </div>
      </div>
      {menu?.kind === 'sync' && <SyncPanel clipId={menu.clipId} x={menu.x} y={menu.y} />}
      {menu?.kind === 'clip' && menuClip && (
        <div className="tl-menu" role="menu" style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          <div className="tl-menu-title dim">{menuClip.clip.media.path.split(/[\\/]/).pop()}</div>
          {ANGLE_IDS.filter((id) => id !== menuClip.angle.id).map((id) => (
            <button
              key={id}
              role="menuitem"
              data-angle={id}
              onClick={() => {
                useStore.getState().moveClip(menu.clipId, id);
                setMenu(null);
              }}
            >
              <span className="tl-swatch" />
              Déplacer vers la caméra {id}
            </button>
          ))}
          <hr />
          <button
            role="menuitem"
            onClick={() => {
              useStore.getState().removeClip(menu.clipId);
              setMenu(null);
            }}
          >
            Retirer ce clip
          </button>
        </div>
      )}
      {menu?.kind === 'plan' && menuSeg && (
        <div className="tl-menu" role="menu" style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          {project.angles.map((a) => {
            const covers = a.clips.some((c) => c.offsetFrames < menuSeg.end && c.offsetFrames + c.media.durationFrames > menuSeg.start);
            const current = a.id === menuSeg.angle;
            return (
              <button
                key={a.id}
                role="menuitem"
                data-angle={a.id}
                className={current ? 'current' : undefined}
                disabled={!covers}
                title={covers ? undefined : 'Cette caméra ne filme pas pendant ce plan'}
                onClick={() => {
                  useStore.getState().setSegmentAngle(menu.index, a.id);
                  setMenu(null);
                }}
              >
                <span className="tl-swatch" />
                Caméra {a.id}
                <span className="dim">Cam {LETTERS[a.id - 1]}</span>
                <kbd>Maj+{a.id}</kbd>
              </button>
            );
          })}
          <hr />
          <button
            role="menuitem"
            onClick={() => {
              split(menu.frame);
              setMenu(null);
            }}
          >
            Couper ici
            <kbd>C</kbd>
          </button>
          <button
            role="menuitem"
            disabled={project.cuts.length < 2}
            onClick={() => {
              useStore.getState().select(menu.index);
              removeSelected();
              setMenu(null);
            }}
          >
            Supprimer le plan
            <kbd>Suppr</kbd>
          </button>
        </div>
      )}
    </div>
  );
}
