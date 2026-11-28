// End-to-end run of the BUILT app on the fixtures, driven over the Chrome DevTools Protocol.
// Not part of `npm run check` (it runs ffmpeg, Electron and optionally Resolve).
//
//   npm run build
//   node scripts/e2e-fixtures.mjs [--multi | --battery] [--export] [--shots docs/screens] [--exe "<portable>\Multicam Switcher.exe"]
//                                 [--port 9541] [--prefix MCTestI]
//
// Default scenario: the 4 "simple" fixtures (one clip per camera) dropped as files.
// --multi: the 4 camera folders of fixtures/media/multi dropped as folders (camera 2 = two clips
// with a hole): grouping into 4 cameras, exact sync of both clips of camera 2, cuts around the hole.
// --battery: the 2 camera folders of fixtures/media/battery (camera B stops 40 s): both clips of B
// at their exact place, sync badges, concordance band, "Positions possibles" panel (screenshot
// 06-concordance.png with --shots), drag off + back with the panel, undo. Default port 9551.
//
// Uses a temporary --user-data-dir and MULTICAM_DATA_DIR (nothing written to %APPDATA% or
// %LOCALAPPDATA%). With --export it clicks "Exporter vers Resolve" (Resolve projects are named
// <prefix>_*, default MCTestI, MCMulti with --multi), checks the plan against the app, and leaves
// the Multicam_Export folder next to the first clip of camera 1 for roundtrip.py (delete it afterwards).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const multi = args.includes('--multi');
const battery = args.includes('--battery');
const PORT = Number(opt('--port', battery ? '9551' : '9541'));
const PREFIX = opt('--prefix', multi ? 'MCMulti' : battery ? 'MCBattery' : 'MCTestI');
const doExport = args.includes('--export');
const shotsDir = args.includes('--shots') ? resolve(ROOT, opt('--shots')) : null;
const readJson = (name) => JSON.parse(readFileSync(join(ROOT, 'fixtures', name), 'utf8').replace(/^﻿/, ''));
const expected = readJson(multi ? 'expected-multi.json' : battery ? 'expected-battery.json' : 'expected.json');
const files = multi || battery ? expected.folders.map((f) => join(ROOT, f)) : expected.angles.map((a) => join(ROOT, a.file));
/** Every clip has its sync result, placed by sound with a reliability of at least 50 %. */
const syncedBySound = (clips) => clips.every((c) => c.sync?.source === 'son' && c.sync.reliability >= 0.5);
const clipsOf = (p) => p.angles.flatMap((a) => a.clips);
const clipAt = (angle, f) => angle?.clips.find((c) => f >= c.offsetFrames && f < c.offsetFrames + c.media.durationFrames) ?? null;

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
  env: { ...process.env, MULTICAM_DATA_DIR: dataDir, MULTICAM_RESOLVE_PREFIX: PREFIX, ELECTRON_RENDERER_URL: '' },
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

const EMPTY_LABEL = "Déposez vos vidéos (jusqu'à 4 caméras, plusieurs clips par caméra)";

/** Drop paths (files or folders) on the window, like a drag from the Explorer. */
const drop = async (paths, x = 800, y = 500) => {
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp('Input.dispatchDragEvent', { type, x, y, data, modifiers: 0 });
  }
};

/** Export through the header button; returns { status, exportDir, planJson, planPath }. */
const exportAndRead = async (exportDir) => {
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
  const planFile = readdirSync(exportDir).find((n) => n.endsWith('.plan.json'));
  check(!!planFile && readdirSync(exportDir).some((n) => n.endsWith('.otio')), `plan.json + .otio in ${exportDir}`);
  check(readdirSync(exportDir).some((n) => n.endsWith('.drp')), '.drp exported');
  const planPath = join(exportDir, planFile);
  return { status, planJson: JSON.parse(readFileSync(planPath, 'utf8')), planPath };
};

/** Frame by frame: the plan's V5 shows what the app shows (same clip, same source frame, holes empty). */
const planMatchesApp = (pr, planJson) => {
  const shift = -Math.min(...clipsOf(pr).map((c) => c.offsetFrames));
  const v5 = planJson.tracks.find((t) => t.kind === 'video' && t.index === 5).items;
  let mismatches = 0;
  const appDur = Math.max(...clipsOf(pr).map((c) => c.offsetFrames + c.media.durationFrames));
  for (let f = 0; f < appDur; f++) {
    const ang = pr.cuts[segAt(pr.cuts, f)].angle;
    const clip = clipAt(pr.angles.find((x) => x.id === ang), f);
    const it = v5.find((i) => i.recIn <= f + shift && f + shift < i.recIn + i.srcOut - i.srcIn);
    const ok = !clip ? !it : it && planJson.sources[it.source].id === clip.id && it.srcIn + f + shift - it.recIn === f - clip.offsetFrames;
    if (!ok) mismatches++;
  }
  check(mismatches === 0, `plan V5 == app montage frame by frame (${appDur} frames, ${v5.length} items)`);
  for (const a of pr.angles) {
    const vk = planJson.tracks.find((t) => t.kind === 'video' && t.index === a.id).items;
    const got = vk.map((i) => `${planJson.sources[i.source].id}@${i.recIn}+${i.srcOut}`);
    const want = a.clips.map((c) => `${c.id}@${c.offsetFrames + shift}+${c.media.durationFrames}`);
    check(JSON.stringify(got) === JSON.stringify(want), `V${a.id}: ${got.join(' ')}`);
  }
};
const segAt = (cuts, f) => cuts.reduce((idx, c, i) => (c.frame <= f ? i : idx), 0);

try {
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await until('app rendered', () => text('.drop-label'));
  check((await text('.drop-label')) === EMPTY_LABEL, 'empty state: whole window is a drop zone');
  if (!battery) await shot(multi ? '06-multi-vide.png' : '01-vide.png');
  if (multi) await multiScenario();
  else if (battery) await batteryScenario();
  else await simpleScenario();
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

async function simpleScenario() {
  // ---------- a. empty -> drop the 4 fixtures -> proxies -> auto sync ----------
  await drop(files);
  await until('4 tiles', async () => (await evaluate(`document.querySelectorAll('.tile.has-angle').length`)) === 4, 30000);
  check(true, 'drop: 4 angles created right after the probe');
  await sleep(700);
  await shot('02-chargement.png');

  const t0 = Date.now();
  const synced = await until(
    'proxies + sync',
    () => {
      const p = savedProject();
      return p && p.angles.length === 4 && clipsOf(p).every((c) => c.proxy.status === 'ready') &&
        clipsOf(p).every((c) => c.sync) ? p : null;
    },
    300000,
    500
  );
  console.log(`     proxies + sync in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  check(synced.version === 2 && synced.angles.every((a) => a.clips.length === 1), '4 files in one folder, 4 camera models: 4 cameras of one clip');
  const offsets = synced.angles.map((a) => a.clips[0].offsetFrames);
  const want = expected.angles.map((a) => a.offsetFramesNormalized);
  check(JSON.stringify(offsets) === JSON.stringify(want), `offsets ${JSON.stringify(offsets)} == expected ${JSON.stringify(want)}`);
  const reliab = clipsOf(synced).map((c) => c.sync.reliability);
  check(syncedBySound(clipsOf(synced)), `placed by sound, reliability ${JSON.stringify(reliab)} >= 0.5 (badge "Son")`);
  check(!synced.syncLocked, 'sync unlocked before the first cut');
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
  check(/Caméra 1/.test(menuText) && /Couper ici/.test(menuText) && /Supprimer le plan/.test(menuText), 'right click opens the plan menu');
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
      JSON.stringify(reopened.angles.map((a) => a.clips[0].offsetFrames)) === JSON.stringify(want) &&
      (await evaluate("document.querySelector('.tl-lock')?.classList.contains('on') ?? false")),
    '"Rouvrir le dernier projet" restores cuts, offsets and lock'
  );

  // ---------- c. export ----------
  if (doExport) {
    const { planJson, planPath } = await exportAndRead(join(dirname(files[0]), 'Multicam_Export'));
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await shot('04-export.png');
    planMatchesApp(finalProject, planJson);
    console.log(`PLAN ${planPath}`);
  }
}

async function multiScenario() {
  // ---------- a. drop the 4 camera folders -> 4 cameras, 5 clips -> clip-by-clip sync ----------
  await drop(files);
  await until('4 cameras', async () => (await evaluate(`document.querySelectorAll('.tile.has-angle').length`)) === 4, 60000);
  check(true, 'drop of 4 folders: 4 camera tiles');
  const t0 = Date.now();
  const synced = await until(
    'proxies + sync',
    () => {
      const p = savedProject();
      if (!p || clipsOf(p).length !== expected.clips.length) return null;
      if (!clipsOf(p).every((c) => c.proxy.status === 'ready')) return null;
      return clipsOf(p).every((c) => c.sync) ? p : null;
    },
    300000,
    500
  );
  console.log(`     proxies + sync in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const rel = (path) => path.slice(ROOT.length + 1).replace(/\\/g, '/');
  const layout = synced.angles.map((a) => `${a.id}: ${a.clips.map((c) => rel(c.media.path)).join(', ')}`);
  const wantLayout = [1, 2, 3, 4].map((id) => `${id}: ${expected.clips.filter((c) => c.angle === id).map((c) => c.file).join(', ')}`);
  check(JSON.stringify(layout) === JSON.stringify(wantLayout), `grouped by folder into 4 cameras: ${layout.join(' | ')}`);
  for (const e of expected.clips) {
    const c = clipsOf(synced).find((x) => rel(x.media.path) === e.file);
    check(c && c.offsetFrames === e.offsetFramesNormalized, `${e.file} at ${c?.offsetFrames} == expected ${e.offsetFramesNormalized}`);
  }
  const reliab = clipsOf(synced).map((c) => c.sync.reliability);
  check(syncedBySound(clipsOf(synced)), `placed by sound, reliability ${JSON.stringify(reliab)} >= 0.5 (badge "Son")`);
  check(synced.cuts.length === 1 && synced.cuts[0].angle === 3, `montage opens on camera 3 (filming at 0): ${JSON.stringify(synced.cuts)}`);
  check(/^multi_/.test(synced.name), `project named after the folder of the cameras: ${synced.name}`);
  await until('videos ready', () => evaluate(`[...document.querySelectorAll('.tile video')].every(v => v.readyState >= 2)`), 30000);
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await shot('07-multi-synchro.png');

  // ---------- b. cuts at the playhead around the hole of camera 2 ----------
  const area = await rectOf('.tl-area');
  const dur = expected.timelineFrames;
  const xOf = (f) => area.x + ((f + 0.5) * area.w) / dur;
  const tcOf = (f) => {
    const b = expected.fps.num / expected.fps.den;
    const p2 = (n) => String(n).padStart(2, '0');
    return `${p2(Math.floor(f / b / 3600))}:${p2(Math.floor(f / b / 60) % 60)}:${p2(Math.floor(f / b) % 60)}:${p2(f % b)}`;
  };
  const seekTo = async (f) => {
    await click(xOf(f), area.y + 10); // ruler
    await until(`playhead at ${f}`, async () => (await text('.tl-tc')) === tcOf(f), 3000, 50);
  };
  const tileSrc = () => evaluate(`document.querySelector('.tile[data-angle="2"] video')?.src ?? null`);
  const cuts = [[150, 1], [250, 2], [370, 4], [460, 2], [560, 1], [640, 4]];
  let srcA = null;
  let srcB = null;
  for (const [f, k] of cuts) {
    await seekTo(f);
    await press(k);
    await sleep(80);
    if (f === 250) srcA = await tileSrc();
    if (f === 460) srcB = await tileSrc();
  }
  check(srcA && srcB && srcA !== srcB, 'tile 2 switches its video to the clip under the playhead');
  let p = await until('cuts saved', () => {
    const q = savedProject();
    return q && q.cuts.length === cuts.length + 1 ? q : null;
  }, 5000);
  console.log(`     cuts: ${JSON.stringify(p.cuts)}`);
  check(p.syncLocked, 'lock on after the first cut');
  await seekTo(400); // inside the hole of camera 2
  check(await evaluate(`document.querySelector('.tile[data-angle="2"]')?.classList.contains('off') ?? false`), 'tile 2 is black in the hole');
  await press(2);
  await sleep(300);
  check(JSON.stringify(savedProject().cuts) === JSON.stringify(p.cuts), 'key 2 refused in the hole (no cut)');

  // Right click on a clip of camera 2: the clip menu.
  const yCam = (i) => area.y + 80 + 44 * i; // rowTop(i) + TRACK_H / 2
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x: xOf(250), y: yCam(1), button: 'right', clickCount: 1 });
  }
  const menuText = await until('clip menu', () => text('.tl-menu'), 3000);
  check(/C0001\.mp4/.test(menuText) && /Déplacer vers la caméra 1/.test(menuText) && /Retirer ce clip/.test(menuText), 'right click on a clip opens the clip menu');
  await shot('08-multi-menu.png');
  await press('Escape');
  await sleep(100);
  check((await text('.tl-menu')) === null, 'Escape closes the menu');
  const finalProject = savedProject();

  // ---------- c. reopen ----------
  await cdp('Page.reload');
  await until('empty state after reload', () => text('.drop-label'), 20000);
  const link = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.innerText === 'Rouvrir le dernier projet');
    const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await click(link.x, link.y);
  await until('reopened', async () => (await evaluate(`document.querySelectorAll('.tile video').length`)) === 4, 20000);
  await sleep(1500);
  const reopened = savedProject();
  const shape = (q) => JSON.stringify(q.angles.map((a) => a.clips.map((c) => [c.id, c.offsetFrames])));
  check(shape(reopened) === shape(finalProject) && JSON.stringify(reopened.cuts) === JSON.stringify(finalProject.cuts),
    '"Rouvrir le dernier projet" restores cameras, clips, offsets and cuts');

  // ---------- d. export ----------
  if (doExport) {
    const cam1 = finalProject.angles.find((a) => a.id === 1).clips[0].media.path;
    const { planJson, planPath } = await exportAndRead(join(dirname(cam1), 'Multicam_Export'));
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await shot('09-multi-export.png');
    check(planJson.sources.length === expected.clips.length, `plan: one source per clip (${planJson.sources.length})`);
    planMatchesApp(finalProject, planJson);
    console.log(`PLAN ${planPath}`);
  }
}

async function batteryScenario() {
  // ---------- a. drop the 2 camera folders -> sync: B2 at its place, not after B1 ----------
  await drop(files);
  await until('2 cameras', async () => (await evaluate(`document.querySelectorAll('.tile.has-angle').length`)) === 2, 60000);
  const t0 = Date.now();
  const synced = await until(
    'proxies + sync',
    () => {
      const p = savedProject();
      if (!p || clipsOf(p).length !== expected.clips.length) return null;
      return clipsOf(p).every((c) => c.proxy.status === 'ready' && c.sync) ? p : null;
    },
    300000,
    500
  );
  console.log(`     proxies + sync in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const rel = (path) => path.slice(ROOT.length + 1).replace(/\\/g, '/');
  const byFile = (p, file) => clipsOf(p).find((x) => rel(x.media.path) === file);
  for (const e of expected.clips) {
    const c = byFile(synced, e.file);
    check(c && c.offsetFrames === e.offsetFramesNormalized, `${e.file} at ${c?.offsetFrames} == expected ${e.offsetFramesNormalized} (${c?.sync?.source} ${c?.sync?.reliability})`);
  }
  check(syncedBySound(clipsOf(synced)), 'every clip placed by sound, reliability >= 50 %');
  const b2File = expected.clips[2].file;
  const b2 = byFile(synced, b2File);
  const b1 = byFile(synced, expected.clips[1].file);
  check(b2.offsetFrames !== b1.offsetFrames + b1.media.durationFrames, 'B2 is not stuck right after B1');
  check(
    b2.sync.predictedOffsetFrames !== undefined && Math.abs(b2.sync.predictedOffsetFrames - b2.offsetFrames) <= 1,
    `the clock of camera B (set by B1) predicts B2 at ${b2.sync.predictedOffsetFrames}`
  );
  await until('videos ready', () => evaluate(`[...document.querySelectorAll('.tile video')].every(v => v.readyState >= 2)`), 30000);

  // ---------- b. badges and concordance band (drawn on the canvas) ----------
  const area = await rectOf('.tl-area');
  const badges = () => evaluate(`JSON.parse(document.querySelectorAll('.tl-canvas')[1].dataset.badges || '[]')`);
  const list = await until('3 badges', async () => {
    const b = await badges();
    return b.length === 3 ? b : null;
  }, 10000);
  check(list.every((b) => /^Son · \d+ %$/.test(b.label)), `badges: ${list.map((b) => b.label).join(' | ')}`);
  const dur = expected.timelineFrames;
  const xOf = (f) => ((f + 0.5) * area.w) / dur; // relative to the track area (view fits the project)
  const bandY = (row) => 60 + 44 * row + 2; // rowTop(row) + inside the 5 px band
  const pixel = (x, y) =>
    evaluate(`(() => { const c = document.querySelectorAll('.tl-canvas')[0]; const d = window.devicePixelRatio || 1;
      return [...c.getContext('2d').getImageData(Math.round(${x} * d), Math.round(${y} * d), 1, 1).data].slice(0, 3); })()`);
  const isGreen = ([r, g, b]) => g > 150 && r < 120 && b < 170;
  const isRed = ([r, g]) => r > 200 && g < 140;
  const b2Mid = b2.offsetFrames + b2.media.durationFrames / 2;
  const green = await until('green band on B2', async () => (isGreen(await pixel(xOf(b2Mid), bandY(1))) ? true : null), 30000);
  check(green, 'concordance band of B2 is green');
  const holeMid = b1.offsetFrames + b1.media.durationFrames + 400;
  const holePx = await pixel(xOf(holeMid), bandY(0));
  check(!isGreen(holePx) && !isRed(holePx), `band of camera A grey during the stop of B (${holePx})`);

  // ---------- c. "Positions possibles" panel ----------
  const b2Badge = list.find((b) => b.clipId === b2.id);
  const openPanel = async (badge) => {
    await click(area.x + badge.x + badge.w / 2, area.y + badge.y + badge.h / 2);
    return until('panel', () => text('.tl-sync'), 3000);
  };
  let panel = await openPanel(b2Badge);
  check(/Positions possibles/.test(panel) && /Concordance du son/.test(panel) && /heure de tournage/.test(panel), 'click on the badge opens "Positions possibles"');
  check(await evaluate(`document.querySelectorAll('.tl-sync svg .peak').length >= 1 && !!document.querySelector('.tl-sync svg .time')`), 'curve with numbered peaks and the shooting time');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await shot('06-concordance.png');
  await press('Escape');
  await sleep(150);
  check((await text('.tl-sync')) === null, 'Escape closes the panel');

  // ---------- d. drag B2 off -> "Manuel", red band; the panel puts it back; undo ----------
  const yClip = area.y + 60 + 44 + 28;
  const x0 = area.x + xOf(b2Mid);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: yClip, button: 'left', clickCount: 1 });
  for (let k = 1; k <= 4; k++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + 2 * k, y: yClip, button: 'left', buttons: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0 + 8, y: yClip, button: 'left', clickCount: 1 });
  let p = await until('drag saved', () => {
    const q = savedProject();
    const c = q && byFile(q, b2File);
    return c && c.offsetFrames !== b2.offsetFrames ? q : null;
  }, 5000);
  const dragged = byFile(p, b2File);
  check(dragged.sync.source === 'manuel', `dragged B2 to ${dragged.offsetFrames}: badge "Manuel"`);
  const red = await until('red band', async () => (isRed(await pixel(xOf(dragged.offsetFrames + 600), bandY(1))) ? true : null), 15000);
  check(red, 'concordance band of B2 turns red once off');
  const manualBadge = await until('Manuel badge', async () => (await badges()).find((b) => b.clipId === b2.id && b.label === 'Manuel') ?? null, 5000);
  panel = await openPanel(manualBadge);
  const peak = await rectOf('.tl-sync svg .peak[data-peak="1"] circle');
  await click(peak.x + peak.w / 2, peak.y + peak.h / 2);
  p = await until('peak 1 chosen', () => {
    const q = savedProject();
    const c = q && byFile(q, b2File);
    return c && c.offsetFrames === b2.offsetFrames ? q : null;
  }, 5000);
  check(true, `click on peak 1 puts B2 back at ${b2.offsetFrames}`);
  await press('Escape');
  await press('z', 2);
  await press('z', 2);
  p = await until('undo x2', () => {
    const q = savedProject();
    const c = q && byFile(q, b2File);
    return c && c.offsetFrames === b2.offsetFrames && c.sync.source === 'son' ? q : null;
  }, 5000);
  check(true, 'Ctrl+Z twice: B2 back to its sound place, badge "Son"');

  // ---------- e. locked: the panel refuses with the usual sentence ----------
  const lock = await rectOf('.tl-lock');
  await click(lock.x + lock.w / 2, lock.y + lock.h / 2);
  await until('locked', () => evaluate("document.querySelector('.tl-lock')?.classList.contains('on') ?? false"), 3000);
  panel = await openPanel((await badges()).find((b) => b.clipId === b2.id));
  const timeBtn = await rectOf('.tl-sync button[data-time]');
  await click(timeBtn.x + timeBtn.w / 2, timeBtn.y + timeBtn.h / 2);
  await until('refusal', async () => /Déverrouillez la synchro pour décaler un clip/.test((await text('.tl-sync')) ?? ''), 3000);
  check(true, 'sync locked: moving from the panel is refused with the usual sentence');
  await press('Escape');
}
