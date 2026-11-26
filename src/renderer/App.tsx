// Single screen (PLAN §8): empty state = whole window is a drop zone; otherwise
// header + program + angle grid + timeline. The whole window always accepts drops (files and
// folders, grouped into cameras); a drop on a camera track adds to that camera (Timeline).
import { useState, type DragEvent } from 'react';
import { Header } from './Header';
import { AngleGrid, ProgramView } from './player';
import { Timeline } from './timeline';
import { useStore } from './store';
import { SHORTCUTS } from './shortcuts';

function droppedPaths(e: DragEvent): string[] {
  return Array.from(e.dataTransfer.files)
    .map((f) => window.api.system.getPathForFile(f))
    .filter(Boolean);
}

function EmptyState({ dragging }: { dragging: boolean }) {
  const loadLast = useStore((s) => s.loadLast);
  const message = useStore((s) => s.message);
  const importing = useStore((s) => s.importing);
  return (
    <div className={`empty${dragging ? ' dragging' : ''}`}>
      <div className="drop-label">Déposez vos vidéos (jusqu'à 4 caméras, plusieurs clips par caméra)</div>
      {importing && <div className="dim">Lecture des fichiers…</div>}
      <button className="link dim" onClick={() => void loadLast()}>
        Rouvrir le dernier projet
      </button>
      {message && <div className="dim">{message}</div>}
    </div>
  );
}

export function App() {
  const hasProject = useStore((s) => s.project !== null);
  const addMedia = useStore((s) => s.addMedia);
  const [dragging, setDragging] = useState(false);

  const dropProps = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!dragging) setDragging(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget === e.target) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      void addMedia(droppedPaths(e));
    }
  };

  if (!hasProject) {
    return (
      <div style={{ height: '100%' }} {...dropProps}>
        <EmptyState dragging={dragging} />
      </div>
    );
  }
  return (
    <div className={`app${dragging ? ' dragging' : ''}`} {...dropProps}>
      <Header />
      <main className="stage">
        <ProgramView />
        <AngleGrid />
      </main>
      <section className="timeline-area">
        <Timeline />
      </section>
      <HelpLine />
    </div>
  );
}

/** Discreet reminder of the basic shortcuts, under the timeline. */
function HelpLine() {
  return (
    <footer className="help">
      {SHORTCUTS.map((s) => (
        <span key={s.keys}>
          <kbd>{s.keys}</kbd> {s.action}
        </span>
      ))}
      <span>Clic droit sur un plan ou un clip : plus d'options</span>
    </footer>
  );
}
