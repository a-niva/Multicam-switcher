// Program monitor (PLAN §8): the active angle at the current frame. It paints the active
// tile's <video> into a canvas (engine.ts), so a cut is instant and needs no second decoder.
// It also hosts the playback engine, which lives as long as a project is open.

import { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { startEngine } from './engine';
import './player.css';

export function ProgramView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = useStore((s) => s.activeAngle);

  useEffect(() => startEngine(canvasRef.current!), []);

  return (
    <div className="program">
      <div className="frame" data-angle={active ?? undefined}>
        <canvas ref={canvasRef} width={960} height={540} />
        {active && <span className="badge">{active}</span>}
      </div>
    </div>
  );
}
