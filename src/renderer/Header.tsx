import { useStore, type SaveState } from './store';

const SAVE_LABEL: Record<SaveState, string> = {
  idle: '',
  pending: 'modifié',
  saving: 'enregistrement…',
  saved: 'enregistré',
  error: "échec de l'enregistrement"
};

function ExportStatus() {
  const st = useStore((s) => s.exportState);
  const openFolder = useStore((s) => s.openExportFolder);
  const locateResolve = useStore((s) => s.locateResolve);
  if (st.status === 'running') {
    return (
      <span className="dim">
        {st.step ?? 'Export'}
        {st.progress !== undefined ? ` · ${Math.round(st.progress * 100)} %` : ''}
      </span>
    );
  }
  if (st.status === 'done') {
    return (
      <span>
        {st.instruction}{' '}
        {st.needsResolve && (
          <>
            <button className="link" onClick={() => void locateResolve()}>
              Indiquer l'emplacement de Resolve…
            </button>{' '}
          </>
        )}
        <button className="link" onClick={() => void openFolder()}>
          Ouvrir le dossier
        </button>
      </span>
    );
  }
  if (st.status === 'error') return <span className="danger">Export impossible : {st.error}</span>;
  return null;
}

/** Shown only while clips are being prepared: switch between fast (GPU + CPU) and quiet (GPU only). */
function PrepSwitch() {
  const preparing = useStore(
    (s) => s.project?.angles.some((a) => a.clips.some((c) => c.proxy.status === 'pending' || c.proxy.status === 'running')) ?? false
  );
  const mode = useStore((s) => s.prepMode);
  const setPrepMode = useStore((s) => s.setPrepMode);
  if (!preparing) return null;
  return (
    <span className="prep" title="S'applique aux clips suivants">
      <span className="dim">Préparation</span>
      <button
        className={`seg${mode === 'fast' ? ' on' : ''}`}
        onClick={() => void setPrepMode('fast')}
        title="La carte graphique et le processeur travaillent ensemble : environ 1,7 fois plus rapide."
      >
        Rapide
      </button>
      <button
        className={`seg${mode === 'quiet' ? ' on' : ''}`}
        onClick={() => void setPrepMode('quiet')}
        title="Seule la carte graphique travaille : l'ordinateur reste fluide, mais c'est plus lent."
      >
        Discrète
      </button>
    </span>
  );
}

export function Header() {
  const name = useStore((s) => s.project?.name ?? '');
  const saveState = useStore((s) => s.saveState);
  const message = useStore((s) => (s.importing ? 'Lecture des fichiers…' : s.message));
  const exporting = useStore((s) => s.exportState.status === 'running');
  const exportToResolve = useStore((s) => s.exportToResolve);
  const save = SAVE_LABEL[saveState];
  return (
    <header className="header">
      <span className="title">
        {name}
        {save && <span className={saveState === 'error' ? 'danger' : 'dim'}> · {save}</span>}
      </span>
      <span className="notice dim" title={message ?? undefined}>
        {message}
      </span>
      <span className="export">
        <PrepSwitch />
        <ExportStatus />
        <button disabled={exporting} onClick={() => void exportToResolve()}>
          Exporter vers Resolve
        </button>
      </span>
    </header>
  );
}
