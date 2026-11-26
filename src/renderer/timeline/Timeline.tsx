// TODO lot D: canvas timeline (ruler + playhead, MONTAGE track, 4 camera tracks with
// waveforms, drag to offset, ‹ ›, "synchro incertaine", "Resynchroniser", lock button, zoom).
import { framesToTimecode } from '../../shared/time';
import { toSegments } from '../../shared/edit/cuts';
import { selectDuration, useStore } from '../store';

export function Timeline() {
  const project = useStore((s) => s.project);
  const frame = useStore((s) => s.frame);
  const playing = useStore((s) => s.playing);
  const duration = useStore(selectDuration);
  const unlockSync = useStore((s) => s.unlockSync);
  if (!project) return null;
  const segments = toSegments(project.cuts, duration);
  return (
    <div style={{ padding: 'var(--space-2) var(--space-4)', display: 'grid', gap: 'var(--space-2)' }}>
      <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center' }}>
        <span className="mono">
          {playing ? '❚❚' : '▶'} {framesToTimecode(frame, project.fps)}
        </span>
        {project.syncLocked && <button onClick={unlockSync}>Synchro verrouillée</button>}
      </div>
      <div style={{ display: 'flex', height: 24 }}>
        {segments.map((seg) => (
          <div
            key={seg.index}
            data-angle={seg.angle}
            style={{ flexGrow: seg.end - seg.start, background: 'var(--angle)', opacity: 0.8 }}
          />
        ))}
      </div>
    </div>
  );
}
