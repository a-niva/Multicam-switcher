// End-to-end run of the BUILT app on the fixtures, driven over the Chrome DevTools Protocol.
// Not part of `npm run check` (it runs ffmpeg, Electron and optionally Resolve).
//
//   npm run build
//   node scripts/e2e-fixtures.mjs [--export] [--shots docs/screens] [--exe "<portable>\Multicam Switcher.exe"]
//
// Uses a temporary --user-data-dir and MULTICAM_DATA_DIR (nothing written to %APPDATA% or
// %LOCALAPPDATA%). With --export it clicks "Exporter vers Resolve" (Resolve projects are named
// MCTestI_*), checks the plan against the app, and leaves fixtures/media/Multicam_Export in place
// for roundtrip.py (delete it afterwards).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9533;
const args = process.argv.slice(2);
const doExport = args.includes('--export');
const shotsDir = args.includes('--shots') ? resolve(ROOT, args[args.indexOf('--shots') + 1]) : null;
const expected = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'expected.json'), 'utf8').replace(/^﻿/, ''));
const files = expected.angles.map((a) => join(ROOT, a.file));

const tmp = mkdtempSync(join(tmpdir(), 'mcam-e2e-'));
const dataDir = join(tmp, 'data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`);
  if (!ok) failures++;
};

// ---------- launch ----------
// --exe <path>: drive a packaged build (e.g. the portable "Multicam Switcher.exe") instead of the repo.
const exe = args.includes('--exe') ? resolve(args[args.indexOf('--exe') + 1]) : null;
const electron = exe ?? join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const appArgs = [...(exe ? [] : [ROOT]), `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'ud')}`];
const app = spawn(electron, appArgs, {
  env: { ...process.env, MULTICAM_DATA_DIR: dataDir, MULTICAM_RESOLVE_PREFIX: 'MCTestI', ELECTRON_RENDERER_URL: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
app.stderr.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(d));

let target;
for (let i = 0; i < 100 && !target; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    target = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
  } catch {
    /* not up yet */
  }
}
if (!target) throw new Error('no CDP page target');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) rej(new Error(JSON.stringify(msg.error)));
    else res(msg.result);
  }
});
const cdp = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception));
  return r.result.value;
};
const until = async (label, fn, timeoutMs = 120000, everyMs = 250) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout: ${label}`);
    await sleep(everyMs);
  }
};
const shot = async (name) => {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shotsDir, name), Buffer.from(data, 'base64'));
  console.log(`     screenshot ${name}`);
};
const KEYS = {
  1: ['1', 'Digit1', 49], 2: ['2', 'Digit2', 50], 3: ['3', 'Digit3', 51], 4: ['4', 'Digit4', 52],
  Space: [' ', 'Space', 32], Delete: ['Delete', 'Delete', 46], Escape: ['Escape', 'Escape', 27],
  z: ['z', 'KeyZ', 90], y: ['y', 'KeyY', 89], c: ['c', 'KeyC', 67]
};
const press = async (k, modifiers = 0) => {
  const [key, code, vk] = KEYS[k];
  const text = key.length === 1 && !modifiers ? key : undefined;
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
};
const click = async (x, y) => {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
};
const rectOf = (sel) =>
  evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect();
    return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })()`);
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`);
const savedProject = () => {
  const dir = join(dataDir, 'projects');
  if (!existsSync(dir)) return null;
  const f = readdirSync(dir).find((n) => n.endsWith('.mcam.json'));
  try {
    return f ? JSON.parse(readFileSync(join(dir, f), 'utf8')) : null;
  } catch {
    return null; // being written
  }
};

try {
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await until('app rendered', () => text('.drop-label'));

  // ---------- a. empty -> drop the 4 fixtures -> proxies -> auto sync ----------
  check((await text('.drop-label')) === 'Déposez 1 à 4 vidéos', 'empty state: whole window is a drop zone');
  await shot('01-vide.png');

  const data = { items: [], files, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp('Input.dispatchDragEvent', { type, x: 800, y: 500, data, modifiers: 0 });
  }
  await until('4 tiles', async () => (await evaluate(`document.querySelectorAll('.tile.has-angle').length`)) === 4, 30000);
  check(true, 'drop: 4 angles created right after the probe');
  await sleep(700);
  await shot('02-chargement.png');

  const t0 = Date.now();
  const synced = await until(
    'proxies + sync',
    () => {
      const p = savedProject();
      return p && p.angles.length === 4 && p.angles.every((a) => a.proxy.status === 'ready') &&
        p.angles.filter((a) => a.id !== 1).every((a) => a.syncConfidence !== undefined) ? p : null;
    },
    300000,
    500
  );
  console.log(`     proxies + sync in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const offsets = synced.angles.map((a) => a.offsetFrames);
  const want = expected.angles.map((a) => a.offsetFramesNormalized);
  check(JSON.stringify(offsets) === JSON.stringify(want), `offsets ${JSON.stringify(offsets)} == expected ${JSON.stringify(want)}`);
  const conf = synced.angles.filter((a) => a.id !== 1).map((a) => +a.syncConfidence.toFixed(2));
  check(conf.every((c) => c >= 2), `confidence ${JSON.stringify(conf)} >= threshold 2`);
  check(!synced.syncLocked, 'sync unlocked before the first cut');
  check((await evaluate(`document.querySelectorAll('.tl-uncertain').length`)) === 0, 'no "synchro incertaine"');
  check(synced.cuts.length === 1 && synced.cuts[0].angle === 3, `montage opens on angle 3 (filming at 0): ${JSON.stringify(synced.cuts)}`);
  await until('videos ready', () => evaluate(`[...document.querySelectorAll('.tile video')].every(v => v.readyState >= 2)`), 30000);

  // ---------- b. playback, live cuts, edits, undo/redo, lock, autosave ----------
  await press('Space');
  const playAt = Date.now();
  const at = async (sec) => {
    const wait = playAt + sec * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
  };
  const tile = async (id) => {
    const r = await rectOf(`.tile[data-angle="${id}"]`);
    await click(r.x + r.w / 2, r.y + r.h / 2);
  };
  const plan = [[5.5, 1], [7, 2], [9, 1], [11, 3], [13, 2], [16, 'tile4'], [18, 1]];
  for (const [sec, k] of plan) {
    await at(sec);
    if (k === 'tile4') await tile(4);
    else await press(k);
    if (sec === 5.5) {
      await sleep(100);
      check((await evaluate("document.querySelector('.tl-lock')?.classList.contains('on') ?? false")), 'lock on after the first cut');
    }
  }
  await at(19);
  await press('Space');
  const tc = await text('.tl-tc');
  console.log(`     paused at ${tc}`);
  check(await evaluate(`[...document.querySelectorAll('.tile video')].some(v => v.currentTime > 5)`), 'videos played');
  await sleep(900);
  const afterCuts = savedProject();
  console.log(`     cuts after live cutting: ${JSON.stringify(afterCuts.cuts)}`);
  check(afterCuts.cuts.length === 8, `7 live cuts recorded (${afterCuts.cuts.length - 1})`);
  check(afterCuts.syncLocked, 'lock saved');

  // Montage row: canvas y = rowTop('montage') + MONTAGE_H / 2 = 26 + 15.
  const area = await rectOf('.tl-area');
  const dur = expected.timelineFrames;
  const xOf = (f) => area.x + ((f + 0.5) * area.w) / dur;
  const yMontage = area.y + 41;
  const segAt = (cuts, f) => cuts.reduce((idx, c, i) => (c.frame <= f ? i : idx), 0);
  const c1 = afterCuts.cuts;
  // Change the angle of the 6th segment (angle 2, after the 3 cut) to 1.
  const segA = c1.findIndex((c, i) => i > 0 && c.angle === 2 && c1[i - 1].angle === 3);
  const midA = Math.round((c1[segA].frame + c1[segA + 1].frame) / 2);
  await click(xOf(midA), yMontage);
  await sleep(100);
  await press(1, 8); // Shift+1 changes the selected plan (plain 1 always cuts live)
  await sleep(100);
  let p = await until('angle change saved', () => {
    const q = savedProject();
    return q && q.cuts[segAt(q.cuts, midA)].angle === 1 ? q : null;
  }, 5000);
  check(true, `selection + Shift+1: plan at ${midA} now angle 1`);
  await press('Escape');
  // Delete the 4th segment (angle 1 between the 2 and the 3).
  const segD = 3;
  const midD = Math.round((p.cuts[segD].frame + p.cuts[segD + 1].frame) / 2);
  const before = p.cuts.length;
  await click(xOf(midD), yMontage);
  await sleep(100);
  await press('Delete');
  p = await until('delete saved', () => {
    const q = savedProject();
    return q && q.cuts.length < before ? q : null;
  }, 5000);
  const deleted = p.cuts;
  check(true, `delete segment at ${midD}: ${before - 1} -> ${deleted.length - 1} cuts`);
  await press('z', 2);
  p = await until('undo saved', () => {
    const q = savedProject();
    return q && q.cuts.length === before ? q : null;
  }, 5000);
  check(true, 'Ctrl+Z restores the segment');
  await press('y', 2);
  p = await until('redo saved', () => {
    const q = savedProject();
    return q && JSON.stringify(q.cuts) === JSON.stringify(deleted) ? q : null;
  }, 5000);
  check(true, 'Ctrl+Y deletes it again');
  check(await text('.header .title').then((t) => t.includes('enregistré')), 'header shows "enregistré" (autosave)');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await shot('03-montage.png');

  // "Couper" (C) splits the plan under the playhead; right click opens the plan menu.
  await press('c');
  p = await until('split saved', () => {
    const q = savedProject();
    return q && q.cuts.length === deleted.length + 1 ? q : null;
  }, 5000);
  check(true, `C splits the plan at the playhead (${deleted.length} -> ${p.cuts.length} cuts)`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x: xOf(midD), y: yMontage, button: 'right', clickCount: 1 });
  }
  const menuText = await until('plan menu', () => text('.tl-menu'), 3000);
  check(/Angle 1/.test(menuText) && /Couper ici/.test(menuText) && /Supprimer le plan/.test(menuText), 'right click opens the plan menu');
  await shot('05-menu.png');
  await press('Escape');
  await sleep(100);
  check((await text('.tl-menu')) === null, 'Escape closes the menu');
  await press('z', 2);
  p = await until('split undone', () => {
    const q = savedProject();
    return q && JSON.stringify(q.cuts) === JSON.stringify(deleted) ? q : null;
  }, 5000);
  check(true, 'Ctrl+Z removes the split');
  const finalProject = p;
  console.log(`     final cuts: ${JSON.stringify(finalProject.cuts)}`);

  // Reload the window: empty state, then "Rouvrir le dernier projet".
  await cdp('Page.reload');
  await until('empty state after reload', () => text('.drop-label'), 20000);
  const link = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.innerText === 'Rouvrir le dernier projet');
    const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await click(link.x, link.y);
  await until('reopened', async () => (await evaluate(`document.querySelectorAll('.tile video').length`)) === 4, 20000);
  await sleep(1500);
  const reopened = savedProject();
  check(
    JSON.stringify(reopened.cuts) === JSON.stringify(finalProject.cuts) &&
      JSON.stringify(reopened.angles.map((a) => a.offsetFrames)) === JSON.stringify(want) &&
      (await evaluate("document.querySelector('.tl-lock')?.classList.contains('on') ?? false")),
    '"Rouvrir le dernier projet" restores cuts, offsets and lock'
  );

  // ---------- c. export ----------
  if (doExport) {
    const btn = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.innerText === 'Exporter vers Resolve');
      const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await click(btn.x, btn.y);
    const e0 = Date.now();
    const status = await until('export done', async () => {
      const t = await text('.header .export');
      return t && !t.startsWith('Exporter') && (t.includes('Ouvrir le dossier') || t.includes('impossible')) ? t : null;
    }, 11 * 60 * 1000, 1000);
    console.log(`     export (${((Date.now() - e0) / 1000).toFixed(1)} s): ${status}`);
    check(/créé et vérifié/.test(status), 'Resolve project created and verified by the bridge');
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await shot('04-export.png');

    const exportDir = join(dirname(files[0]), 'Multicam_Export');
    const planFile = readdirSync(exportDir).find((n) => n.endsWith('.plan.json'));
    check(!!planFile && readdirSync(exportDir).some((n) => n.endsWith('.otio')), `plan.json + .otio in ${exportDir}`);
    check(readdirSync(exportDir).some((n) => n.endsWith('.drp')), '.drp exported');
    const planJson = JSON.parse(readFileSync(join(exportDir, planFile), 'utf8'));
    // Frame by frame: the plan's V5 shows what the app shows.
    const pr = finalProject;
    const shift = -Math.min(...pr.angles.map((a) => a.offsetFrames));
    const v5 = planJson.tracks.find((t) => t.kind === 'video' && t.index === 5).items;
    let mismatches = 0;
    const appDur = Math.max(...pr.angles.map((a) => a.offsetFrames + a.media.durationFrames));
    for (let f = 0; f < appDur; f++) {
      const ang = pr.cuts[segAt(pr.cuts, f)].angle;
      const a = pr.angles.find((x) => x.id === ang);
      const src = f - a.offsetFrames;
      const it = v5.find((i) => i.recIn <= f + shift && f + shift < i.recIn + i.srcOut - i.srcIn);
      const ok = src < 0 || src >= a.media.durationFrames ? !it : it && it.angle === ang && it.srcIn + f + shift - it.recIn === src;
      if (!ok) mismatches++;
    }
    check(mismatches === 0, `plan V5 == app montage frame by frame (${appDur} frames, ${v5.length} items)`);
    for (const a of pr.angles) {
      const vk = planJson.tracks.find((t) => t.kind === 'video' && t.index === a.id).items[0];
      check(vk.recIn === a.offsetFrames + shift && vk.srcOut === a.media.durationFrames, `V${a.id} at ${vk.recIn} (app offset ${a.offsetFrames})`);
    }
    console.log(`PLAN ${join(exportDir, planFile)}`);
  }
} catch (e) {
  failures++;
  console.log('FAIL', e.message);
  await shot('error.png').catch(() => undefined);
} finally {
  ws.close();
  app.kill();
  console.log(`DATA ${dataDir}`);
  console.log(failures === 0 ? 'E2E: PASS' : `E2E: FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}
