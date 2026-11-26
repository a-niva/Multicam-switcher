// 2x2 grid of slaved angle tiles (PLAN §8): badge, active outline, black out of range,
// inline preparation progress / error with one action, click = key, brief blink on a refused key.
// Each tile holds ONE <video>: the clip of its camera under the playhead (or the next one during
// a hole). The <video> elements are driven by engine.ts, never by React.

import { useState, type MouseEvent } from 'react';
import { toMediaUrl } from '../../shared/ipc';
import type { AngleId } from '../../shared/types';
import { ANGLE_IDS } from '../../shared/types';
import { useStore } from '../store';
import { registerVideo } from './engine';
import { isPlayable, playerClip } from './sync';
import './player.css';

function Tile({ id }: { id: AngleId }) {
  const clip = useStore((s) => playerClip(s.project?.angles.find((a) => a.id === id), s.frame));
  const clipCount = useStore((s) => s.project?.angles.find((a) => a.id === id)?.clips.length ?? 0);
  const active = useStore((s) => s.activeAngle === id);
  const onAir = useStore((s) => isPlayable(playerClip(s.project?.angles.find((a) => a.id === id), s.frame), s.frame));
  const flashNonce = useStore((s) => (s.flash?.angle === id ? s.flash.nonce : null));
  const pressAngle = useStore((s) => s.pressAngle);
  const retryClip = useStore((s) => s.retryClip);
  const relocateClip = useStore((s) => s.relocateClip);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0); // remounts the <video> after a playback error

  if (!clip) return <div className="tile" data-angle={id} />;

  const { proxy } = clip;
  const src = proxy.status === 'ready' && proxy.videoPath ? toMediaUrl(proxy.videoPath) : null;
  const error = proxy.status === 'error' ? (proxy.error ?? 'Préparation de la vidéo impossible.') : src ? videoError : null;
  const relocate = proxy.status === 'error' && proxy.errorKind === 'missing';

  const act = (e: MouseEvent) => {
    e.stopPropagation();
    if (videoError) setAttempt((n) => n + 1);
    setVideoError(null);
    void (relocate ? relocateClip(clip.id) : retryClip(clip.id));
  };

  return (
    <div
      data-angle={id}
      className={`tile has-angle${active ? ' active' : ''}${onAir && !error ? '' : ' off'}`}
      onClick={() => pressAngle(id)}
    >
      {src && (
        <video
          key={`${clip.id}#${src}#${attempt}`}
          ref={(el) => registerVideo(id, clip.id, el)}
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
          <span className="danger">
            {clipCount > 1 ? `${clip.media.path.split(/[\\/]/).pop()} : ` : ''}
            {error}
          </span>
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
