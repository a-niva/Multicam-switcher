// TODO lot C: 2x2 grid of slaved <video> tiles (badge, active outline, black when out of range,
// inline progress / error with "Réessayer" or "Relocaliser", click = key, blink on refused key).
import type { CSSProperties } from 'react';
import type { AngleId } from '../../shared/types';
import { ANGLE_IDS } from '../../shared/types';
import { useStore } from '../store';

const tileStyle = (active: boolean): CSSProperties => ({
  position: 'relative',
  background: '#000',
  borderRadius: 'var(--radius)',
  outline: active ? '2px solid var(--angle)' : '1px solid var(--border)',
  outlineOffset: active ? -2 : -1,
  cursor: 'pointer'
});

function Tile({ id }: { id: AngleId }) {
  const angle = useStore((s) => s.project?.angles.find((a) => a.id === id));
  const active = useStore((s) => s.activeAngle === id);
  const pressAngle = useStore((s) => s.pressAngle);
  if (!angle) return <div style={{ ...tileStyle(false), cursor: 'default' }} />;
  const { proxy } = angle;
  return (
    <div data-angle={id} style={tileStyle(active)} onClick={() => pressAngle(id)}>
      <span style={{ position: 'absolute', top: 6, left: 8, color: 'var(--angle)', fontWeight: 600 }}>{id}</span>
      <span className="dim" style={{ position: 'absolute', bottom: 6, left: 8, right: 8, textAlign: 'center' }}>
        {proxy.status === 'error' ? (
          <span className="danger">{proxy.error}</span>
        ) : proxy.status === 'ready' ? (
          ''
        ) : (
          `proxy ${Math.round(proxy.progress * 100)} %`
        )}
      </span>
    </div>
  );
}

export function AngleGrid() {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '1fr 1fr',
        gap: 'var(--space-2)',
        height: '100%'
      }}
    >
      {ANGLE_IDS.map((id) => (
        <Tile key={id} id={id} />
      ))}
    </div>
  );
}
