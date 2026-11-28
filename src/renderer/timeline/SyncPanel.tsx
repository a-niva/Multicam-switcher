// "Positions possibles" panel, opened by a click on the sync badge of a clip: the sound
// concordance as a function of the clip position (the curve), the best positions numbered with
// their score, the shooting time (dashed) and the current position. A click on a position moves
// the clip there (undoable, refused while the sync is locked).
import { useState } from 'react';
import { findClip } from '../../shared/project';
import { framesToTimecode } from '../../shared/time';
import type { Rational } from '../../shared/types';
import { useStore } from '../store';

const W = 324;
const H = 96;
const PAD = 10;

function tc(frame: number, fps: Rational): string {
  return frame < 0 ? `-${framesToTimecode(-frame, fps)}` : framesToTimecode(frame, fps);
}

export const LOCK_HINT = 'Déverrouillez la synchro pour décaler un clip.';

export function SyncPanel({ clipId, x, y }: { clipId: string; x: number; y: number }) {
  const project = useStore((s) => s.project);
  const [refused, setRefused] = useState(false);
  const found = project ? findClip(project, clipId) : null;
  if (!project || !found) return null;
  const { clip } = found;
  const s = clip.sync;
  const fps = project.fps;
  const candidates = s?.candidates ?? [];
  const range = s?.curveRange;
  const curve = s?.curve;

  const choose = (offset: number) => {
    const st = useStore.getState();
    if (st.project?.syncLocked) {
      setRefused(true);
      return;
    }
    setRefused(false);
    st.setClipOffset(clipId, offset);
  };

  // Frame -> x inside the drawing.
  const span = range ? Math.max(1, range[1] - range[0]) : 1;
  const px = (f: number) => PAD + ((f - (range?.[0] ?? 0)) / span) * (W - 2 * PAD);
  const py = (v: number) => H - 8 - v * (H - 24);
  const inside = (f: number) => !!range && f >= range[0] && f <= range[1];
  let path = '';
  if (curve && range) {
    path = curve.map((v, i) => `${i === 0 ? 'M' : 'L'}${(PAD + ((i + 0.5) / curve.length) * (W - 2 * PAD)).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
  }
  const valueAt = (f: number) => {
    if (!curve || !range) return 0;
    const i = Math.min(curve.length - 1, Math.max(0, Math.floor(((f - range[0]) / span) * curve.length)));
    return curve[i];
  };

  // Above the badge (the timeline is at the bottom: the clip and its band stay visible), inside the window.
  const left = Math.max(8, Math.min(x, window.innerWidth - W - 40));
  const top = y > 300 ? y - 290 : Math.min(y + 16, window.innerHeight - 290);
  const predicted = s?.predictedOffsetFrames;

  return (
    <div className="tl-menu tl-sync" role="dialog" aria-label="Positions possibles" style={{ left, top }} onContextMenu={(e) => e.preventDefault()}>
      <div className="tl-sync-title">
        Positions possibles
        <span className="dim">{clip.media.path.split(/[\\/]/).pop()}</span>
      </div>
      {curve && range ? (
        <>
          <div className="dim tl-sync-note">Concordance du son selon la position du clip</div>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
            <path className="area" d={`${path} L${W - PAD},${H - 8} L${PAD},${H - 8} Z`} />
            <path className="curve" d={path} />
            {predicted !== undefined && inside(predicted) && <line className="time" x1={px(predicted)} x2={px(predicted)} y1={6} y2={H - 4} />}
            {inside(clip.offsetFrames) && <line className="now" x1={px(clip.offsetFrames)} x2={px(clip.offsetFrames)} y1={6} y2={H - 4} />}
            {candidates.map((c, i) =>
              inside(c.offsetFrames) ? (
                <g key={i} className="peak" data-peak={i + 1} onClick={() => choose(c.offsetFrames)}>
                  <title>{`Placer le clip à ${tc(c.offsetFrames, fps)}`}</title>
                  <circle cx={px(c.offsetFrames)} cy={Math.max(10, py(valueAt(c.offsetFrames)) - 9)} r={7} />
                  <text x={px(c.offsetFrames)} y={Math.max(10, py(valueAt(c.offsetFrames)) - 9)}>
                    {i + 1}
                  </text>
                </g>
              ) : null
            )}
          </svg>
          <div className="tl-sync-legend dim">
            <span className="now">position actuelle</span>
            {predicted !== undefined && <span className="time">heure de tournage</span>}
          </div>
        </>
      ) : (
        <div className="dim tl-sync-note">
          {s?.source === 'heure'
            ? 'Le son ne permet pas de placer ce clip : il est placé d’après son heure de tournage.'
            : 'Le son ne permet pas de placer ce clip. Glissez-le à sa place.'}
        </div>
      )}
      {candidates.length > 0 && <hr />}
      {candidates.map((c, i) => (
        <button key={i} role="menuitem" data-peak={i + 1} className={c.offsetFrames === clip.offsetFrames ? 'current' : undefined} onClick={() => choose(c.offsetFrames)}>
          <span className="num">{i + 1}</span>
          <span className="mono">{tc(c.offsetFrames, fps)}</span>
          <span className="pct">{Math.round(c.score * 100)} %</span>
        </button>
      ))}
      {predicted !== undefined && (
        <button role="menuitem" data-time onClick={() => choose(predicted)}>
          <span className="num">◷</span>
          <span className="mono">{tc(predicted, fps)}</span>
          <span className="pct">heure de tournage</span>
        </button>
      )}
      {refused && <div className="dim tl-sync-note">{LOCK_HINT}</div>}
    </div>
  );
}
