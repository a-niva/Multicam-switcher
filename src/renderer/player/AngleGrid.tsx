// 2x2 grid of slaved angle tiles (PLAN §8): badge, active outline, black out of range,
// inline proxy progress / error with one action, click = key, brief blink on a refused key.
// The <video> elements are driven by engine.ts, never by React.

import { useState, type MouseEvent } from 'react';
import { toMediaUrl } from '../../shared/ipc';
import type { AngleId } from '../../shared/types';
import { ANGLE_IDS } from '../../shared/types';
import { useStore } from '../store';
import { registerVideo } from './engine';
import { isPlayable } from './sync';
import './player.css';

function Tile({ id }: { id: AngleId }) {
  const angle = useStore((s) => s.project?.angles.find((a) => a.id === id));
  const active = useStore((s) => s.activeAngle === id);
  const onAir = useStore((s) => {
    const a = s.project?.angles.find((x) => x.id === id);
    return !!a && isPlayable(a, s.frame);
  });
  const flashNonce = useStore((s) => (s.flash?.angle === id ? s.flash.nonce : null));
  const pressAngle = useStore((s) => s.pressAngle);
  const retryAngle = useStore((s) => s.retryAngle);
  const relocateAngle = useStore((s) => s.relocateAngle);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0); // remounts the <video> after a playback error

  if (!angle) return <div className="tile" data-angle={id} />;

  const { proxy } = angle;
  const src = proxy.status === 'ready' && proxy.videoPath ? toMediaUrl(proxy.videoPath) : null;
  const error = proxy.status === 'error' ? (proxy.error ?? 'Préparation de la vidéo impossible.') : src ? videoError : null;
  const relocate = proxy.status === 'error' && proxy.errorKind === 'missing';

  const act = (e: MouseEvent) => {
    e.stopPropagation();
    if (videoError) setAttempt((n) => n + 1);
    setVideoError(null);
    void (relocate ? relocateAngle(id) : retryAngle(id));
  };

  return (
    <div
      data-angle={id}
      className={`tile has-angle${active ? ' active' : ''}${onAir && !error ? '' : ' off'}`}
      onClick={() => pressAngle(id)}
    >
      {src && (
        <video
          key={`${src}#${attempt}`}
          ref={(el) => registerVideo(id, el)}
          src={src}
          preload="auto"
          muted
          playsInline
          disablePictureInPicture
          onError={() => setVideoError('Lecture de la vidéo impossible.')}
          onLoadedData={() => setVideoError(null)}
        />
      )}
      <span className="badge">{id}</span>
      {error ? (
        <div className="status">
          <span className="danger">{error}</span>
          <button onClick={act}>{relocate ? 'Retrouver le fichier' : 'Réessayer'}</button>
        </div>
      ) : (
        !src && (
          <div className="status dim">
            <span>Préparation {Math.round(proxy.progress * 100)} %</span>
            <div className="bar">
              <div style={{ width: `${Math.round(proxy.progress * 100)}%` }} />
            </div>
          </div>
        )
      )}
      {flashNonce !== null && <div key={flashNonce} className="flash" />}
    </div>
  );
}

export function AngleGrid() {
  return (
    <div className="angle-grid">
      <div className="tiles">
        {ANGLE_IDS.map((id) => (
          <Tile key={id} id={id} />
        ))}
      </div>
    </div>
  );
}
