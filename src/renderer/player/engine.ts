// Playback engine: one requestAnimationFrame loop that
//  1. runs the project clock (performance.now) and advances the store's `frame` while playing,
//  2. slaves the 4 tile <video> elements to it (sync.ts rules): one per angle, holding the clip
//     of that angle under the playhead (the tile swaps its source; black between two clips),
//  3. paints the active angle into the program canvas.
// The clock never reads the videos: cuts are dated by the clock alone (PLAN §5).

import type { AngleId, Clip } from '../../shared/types';
import { clipAt } from '../../shared/project';
import { selectDuration, useStore } from '../store';
import { audibleAngle, clipTime, clockPosition, isPlayable, slaveAction } from './sync';

/** The tile <video> of each angle and the id of the clip it currently holds. */
const videos = new Map<AngleId, { el: HTMLVideoElement; clipId: string }>();

/** Ref callback target for a tile <video> holding clip `clipId` (null on unmount). */
export function registerVideo(id: AngleId, clipId: string, el: HTMLVideoElement | null): void {
  if (el) videos.set(id, { el, clipId });
  else if (videos.get(id)?.clipId === clipId) videos.delete(id);
}

/** The angle's video, only if it holds the clip covering `frame`. */
function videoFor(id: AngleId, clip: Clip | null): HTMLVideoElement | undefined {
  const v = videos.get(id);
  return v && clip && v.clipId === clip.id ? v.el : undefined;
}

/** After a seek while playing, let the rate correction work this long before seeking again. */
const SEEK_COOLDOWN_MS = 400;

/** Starts the loop, painting the program into `canvas`. Returns the stop function. */
export function startEngine(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d');
  let raf = 0;
  let wasPlaying = false;
  let anchorFrame = 0;
  let anchorMs = 0;
  let lastSetFrame = -1;
  const lastSeekMs = new Map<AngleId, number>();

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    let st = useStore.getState();
    const project = st.project;
    if (!project) {
      wasPlaying = false;
      return;
    }

    // 1. Clock.
    let position = st.frame;
    if (st.playing) {
      const last = selectDuration(st) - 1;
      if (!wasPlaying && st.frame >= last) st.seek(0); // play from the end restarts
      st = useStore.getState();
      if (!wasPlaying || st.frame !== lastSetFrame) {
        // Play started, or the playhead was moved meanwhile (ruler click): re-anchor.
        anchorFrame = st.frame;
        anchorMs = now;
        lastSetFrame = st.frame;
      }
      position = clockPosition(anchorFrame, now - anchorMs, project.fps);
      const f = Math.floor(position);
      if (f >= last) {
        st.seek(last);
        st.pause();
        position = Math.max(0, last);
      } else if (f !== st.frame) {
        st.seek(f);
      }
      lastSetFrame = useStore.getState().frame;
    }
    st = useStore.getState();
    const playing = st.playing;
    wasPlaying = playing;
    if (!playing) position = st.frame;

    // 2. Videos.
    const heard = audibleAngle(project, Math.floor(position));
    for (const angle of project.angles) {
      const clip = clipAt(angle, Math.floor(position));
      const held = videos.get(angle.id)?.el;
      const v = videoFor(angle.id, clip);
      if (held && held !== v) {
        // Between two clips (or the tile is still loading the next one): silent and still.
        held.muted = true;
        if (!held.paused) held.pause();
      }
      if (!v || !clip) continue;
      v.muted = angle.id !== heard;
      const target = clipTime(position, clip, project.fps);
      if (target === null || v.readyState < HTMLMediaElement.HAVE_METADATA) {
        if (!v.paused) v.pause();
        continue;
      }
      if (v.seeking) continue;
      const action = slaveAction(v.currentTime, target, project.fps, playing);
      if (playing) {
        if (action.kind === 'seek') {
          if (now - (lastSeekMs.get(angle.id) ?? -Infinity) > SEEK_COOLDOWN_MS) {
            v.currentTime = target;
            lastSeekMs.set(angle.id, now);
          }
        } else if (action.kind === 'rate' && Math.abs(v.playbackRate - action.rate) > 0.001) {
          v.playbackRate = action.rate;
        }
        if (v.paused) v.play().catch(() => {});
      } else {
        if (!v.paused) v.pause();
        if (v.playbackRate !== 1) v.playbackRate = 1;
        if (action.kind === 'seek') v.currentTime = target;
      }
    }

    // 3. Program.
    if (!ctx) return;
    const active = project.angles.find((a) => a.id === st.activeAngle);
    const activeClip = active ? clipAt(active, st.frame) : null;
    const v = active ? videoFor(active.id, activeClip) : undefined;
    if (v && isPlayable(activeClip, st.frame) && v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      if (canvas.width !== v.videoWidth || canvas.height !== v.videoHeight) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
      }
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  };

  raf = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(raf);
    for (const v of videos.values()) v.el.pause();
  };
}
