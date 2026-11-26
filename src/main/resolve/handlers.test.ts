import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportProgress, MainContext } from '../../shared/ipc';
import type { TimelinePlan } from '../../shared/types';
import {
  RESOLVE_SCRIPT_API,
  RESOLVE_SCRIPT_LIB,
  buildCommand,
  createResolveHandlers,
  exportBaseName,
  parseLine
} from './handlers';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mcam-resolve-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function plan(): TimelinePlan {
  return {
    name: 'Concert: 26/11',
    fps: { num: 25, den: 1 },
    durationFrames: 300,
    sources: [
      { id: 'a2c1', angle: 2, path: join(dir, 'other', 'b.mp4'), durationFrames: 250 },
      { id: 'a1c1', angle: 1, path: join(dir, 'cam', 'a.mp4'), durationFrames: 300 }
    ],
    tracks: [{ kind: 'video', index: 1, name: 'Cam 1', items: [{ source: 1, srcIn: 0, srcOut: 300, recIn: 0 }] }]
  };
}

/** spawn mock: writes `lines` on stdout then exits with `code`. */
function fakeSpawn(lines: string[], code: number, stderr = '') {
  return vi.fn(() => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough; stderr: PassThrough; kill: () => void;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn();
    setImmediate(() => {
      if (stderr) child.stderr.write(stderr);
      child.stdout.end(lines.map((l) => l + '\r\n').join(''));
      child.stdout.on('close', () => child.emit('close', code));
      child.stdout.resume();
    });
    return child;
  });
}

function ctx(events: ExportProgress[]): MainContext {
  return {
    send: (_c, p) => events.push(p as ExportProgress),
    paths: { appData: dir, projects: dir, jobs: dir, cache: dir }
  };
}

describe('buildCommand', () => {
  it('runs py -3.13 with the Resolve scripting environment', () => {
    const c = buildCommand('C:\\app\\multicam_build.py', 'C:\\x\\p.plan.json', 'C:\\x', { PATH: 'P' });
    expect(c.command).toBe('py');
    expect(c.args).toEqual(['-3.13', 'C:\\app\\multicam_build.py', '--plan', 'C:\\x\\p.plan.json', '--out-dir', 'C:\\x']);
    expect(c.env).toMatchObject({
      PATH: 'P',
      RESOLVE_SCRIPT_API,
      RESOLVE_SCRIPT_LIB,
      PYTHONPATH: join(RESOLVE_SCRIPT_API, 'Modules'),
      PYTHONIOENCODING: 'utf-8'
    });
    const t = buildCommand('s.py', 'p.json', 'o', { MULTICAM_RESOLVE_PREFIX: 'MCTest' });
    expect(t.args.slice(-2)).toEqual(['--prefix', 'MCTest']);
    expect(RESOLVE_SCRIPT_LIB).toMatch(/fusionscript\.dll$/);
  });
});

describe('parseLine', () => {
  it('parses step, error and done lines', () => {
    expect(parseLine('{"step": "Cr\\u00e9ation du projet", "progress": 0.15}')).toEqual({
      kind: 'step', step: 'Création du projet', progress: 0.15
    });
    expect(parseLine('{"error": "plan invalide"}\r')).toEqual({ kind: 'error', error: 'plan invalide' });
    expect(parseLine('{"done": {"project": "Multicam_x_1", "drp": "C:\\\\x.drp"}}')).toEqual({
      kind: 'done', done: { project: 'Multicam_x_1', drp: 'C:\\x.drp' }
    });
  });

  it('ignores noise and clamps progress', () => {
    expect(parseLine('fusionscript loaded')).toBeNull();
    expect(parseLine('{broken')).toBeNull();
    expect(parseLine('{"other": 1}')).toBeNull();
    expect(parseLine('{"step": "x", "progress": 3}')).toEqual({ kind: 'step', step: 'x', progress: 1 });
  });
});

describe('export:resolve', () => {
  it('writes the plan next to angle 1, relays progress and reports the project', async () => {
    const spawn = fakeSpawn(
      [
        'noise',
        '{"step": "Connexion \\u00e0 Resolve", "progress": 0.05}',
        '{"done": {"project": "Multicam_Concert_ 26_11_20261126_120000", "drp": "x.drp"}}'
      ],
      0
    );
    const events: ExportProgress[] = [];
    const h = createResolveHandlers(ctx(events), { spawn: spawn as never, scriptPath: 'S.py' });
    const res = await h['export:resolve'](plan());

    const folder = join(dir, 'cam', 'Multicam_Export');
    expect(res.folder).toBe(folder);
    expect(res.instruction).toContain('Multicam_Concert_ 26_11_20261126_120000');
    const planPath = join(folder, 'Concert_ 26_11.plan.json');
    expect(JSON.parse(await readFile(planPath, 'utf8'))).toEqual(plan());
    expect(spawn).toHaveBeenCalledWith(
      'py',
      ['-3.13', 'S.py', '--plan', planPath, '--out-dir', folder],
      expect.objectContaining({ windowsHide: true })
    );
    expect(events).toContainEqual({ step: 'Connexion à Resolve', progress: 0.05 });
    expect(events.at(-1)).toEqual({ step: 'Terminé', progress: 1 });
  });

  it('reports the script error with the OTIO fallback', async () => {
    const spawn = fakeSpawn(['{"error": "la timeline relue ne correspond pas au plan."}'], 1);
    const h = createResolveHandlers(ctx([]), { spawn: spawn as never, scriptPath: 'S.py' });
    const res = await h['export:resolve'](plan());
    expect(res.instruction).toMatch(/^Échec de l'export Resolve : la timeline relue ne correspond pas au plan\. /);
    expect(res.instruction).toMatch(/Concert_ 26_11\.otio/);
  });

  it('explains a Python crash when no JSON came back', async () => {
    const spawn = fakeSpawn([], -1073741819);
    const h = createResolveHandlers(ctx([]), { spawn: spawn as never, scriptPath: 'S.py' });
    const res = await h['export:resolve'](plan());
    expect(res.instruction).toContain('Python 3.13 requis');
  });

  it('reports a missing py launcher', async () => {
    const spawn = vi.fn(() => {
      const child = new EventEmitter();
      setImmediate(() => child.emit('error', Object.assign(new Error('spawn py ENOENT'), { code: 'ENOENT' })));
      return child;
    });
    const h = createResolveHandlers(ctx([]), { spawn: spawn as never, scriptPath: 'S.py' });
    const res = await h['export:resolve'](plan());
    expect(res.instruction).toContain('Python introuvable');
  });
});

describe('exportBaseName', () => {
  it('replaces forbidden characters', () => {
    expect(exportBaseName('a/b:c?')).toBe('a_b_c_');
    expect(exportBaseName(' .. ')).toBe('Projet');
  });
});

describe('buildCommand with the bundled Python (portable app)', () => {
  it('runs resources\\python\\python.exe directly, without the py launcher flag', () => {
    const exe = 'C:\\App\\resources\\python\\python.exe';
    const cmd = buildCommand('s.py', 'p.json', 'out', {}, exe);
    expect(cmd.command).toBe(exe);
    expect(cmd.args).toEqual(['s.py', '--plan', 'p.json', '--out-dir', 'out']);
  });
  it('falls back to `py -3.13` when no bundled Python exists', () => {
    const cmd = buildCommand('s.py', 'p.json', 'out', {}, null);
    expect(cmd.command).toBe('py');
    expect(cmd.args.slice(0, 2)).toEqual(['-3.13', 's.py']);
  });
});

describe('Resolve installed outside its default folder', () => {
  it('export without Resolve: writes the files, does not run Python, asks to locate Resolve', async () => {
    const spawn = vi.fn();
    const h = createResolveHandlers(ctx([]), { spawn: spawn as never, scriptPath: 'S.py', resolveDir: null });
    const res = await h['export:resolve'](plan());
    expect(res.needsResolve).toBe(true);
    expect(res.instruction).toMatch(/introuvable/);
    expect(res.instruction).toMatch(/Concert_ 26_11\.otio/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a folder without Resolve, remembers a real one', async () => {
    const h = createResolveHandlers(ctx([]));
    const bad = await h['export:setResolvePath'](join(dir, 'Resolve.exe'));
    expect(bad.ok).toBe(false);
    const install = join(dir, 'Resolve 20');
    await mkdir(install, { recursive: true });
    await writeFile(join(install, 'Resolve.exe'), '');
    await writeFile(join(install, 'fusionscript.dll'), '');
    const good = await h['export:setResolvePath'](join(install, 'Resolve.exe'));
    expect(good.ok).toBe(true);
    expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')).resolveDir).toBe(install);
  });

  it('passes the picked folder to the Python script', () => {
    const c = buildCommand('s.py', 'p.json', 'out', {}, null, 'D:\\Apps\\Resolve');
    expect(c.env.RESOLVE_SCRIPT_LIB).toBe('D:\\Apps\\Resolve\\fusionscript.dll');
    expect(c.env.MULTICAM_RESOLVE_EXE).toBe('D:\\Apps\\Resolve\\Resolve.exe');
  });
});