// export:* channels (lot E, PLAN §9, docs/DECISIONS.md).
// Writes <name>.plan.json + <name>.otio into <folder of angle 1>\Multicam_Export\, then runs
// `py -3.13 resolve-bridge/multicam_build.py --plan ... --out-dir ...` (external scripting,
// Python 3.13 only) and relays its JSON-lines progress as 'export:progress'.

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { toOtio } from '../../shared/export/otio';
import type { ExportResult, InvokeHandlers, MainContext } from '../../shared/ipc';
import type { TimelinePlan } from '../../shared/types';

export const RESOLVE_SCRIPT_API = join(
  process.env.PROGRAMDATA ?? 'C:\\ProgramData',
  'Blackmagic Design\\DaVinci Resolve\\Support\\Developer\\Scripting'
);
export const DEFAULT_RESOLVE_DIR = 'C:\\Program Files\\Blackmagic Design\\DaVinci Resolve';
export const RESOLVE_SCRIPT_LIB = join(DEFAULT_RESOLVE_DIR, 'fusionscript.dll');

/** A folder is a Resolve install when it holds both Resolve.exe and the scripting library. */
export function isResolveDir(dir: string | undefined | null): dir is string {
  return !!dir && existsSync(join(dir, 'Resolve.exe')) && existsSync(join(dir, 'fusionscript.dll'));
}

/** Resolve install folder: the one the user picked (settings), else the default one, else null. */
export function findResolveDir(saved?: string | null): string | null {
  for (const d of [saved, DEFAULT_RESOLVE_DIR]) if (isResolveDir(d)) return d;
  return null;
}

interface Settings {
  resolveDir?: string;
}
function settingsPath(ctx: MainContext): string {
  return join(ctx.paths.appData, 'settings.json');
}
function readSettings(ctx: MainContext): Settings {
  try {
    return JSON.parse(readFileSync(settingsPath(ctx), 'utf8')) as Settings;
  } catch {
    return {};
  }
}
const TIMEOUT_MS = 10 * 60 * 1000;
const ACCESS_VIOLATION = [-1073741819, 3221225477];

export type BridgeEvent =
  | { kind: 'step'; step: string; progress: number }
  | { kind: 'error'; error: string }
  | { kind: 'done'; done: { project: string; timeline?: string; drp?: string | null; items?: number } };

type SpawnFn = typeof nodeSpawn;

export interface ResolveDeps {
  spawn?: SpawnFn;
  scriptPath?: string;
  /** Resolve install folder (tests); default: settings, then the standard folder. */
  resolveDir?: string | null;
}

/** Same rules as safe_name() in multicam_build.py. */
export function exportBaseName(name: string): string {
  const s = name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^[ .]+|[ .]+$/g, '');
  return s || 'Projet';
}

export function exportFolder(plan: TimelinePlan): string {
  const first = plan.sources.find((s) => s.angle === 1) ?? plan.sources[0];
  if (!first) throw new Error('Aucun angle à exporter.');
  return join(dirname(first.path), 'Multicam_Export');
}

/** Python 3.13 bundled with the portable app (resources\python\python.exe), if present. */
export function bundledPython(resourcesPath: string | undefined = process.resourcesPath): string | null {
  if (!resourcesPath) return null;
  const exe = join(resourcesPath, 'python', 'python.exe');
  return existsSync(exe) ? exe : null;
}

export function buildCommand(
  scriptPath: string,
  planPath: string,
  outDir: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  pythonExe: string | null = bundledPython(),
  resolveDir: string = DEFAULT_RESOLVE_DIR
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  return {
    // Bundled embeddable Python 3.13 when packaged, else the system launcher `py -3.13`.
    command: pythonExe ?? 'py',
    // MULTICAM_RESOLVE_PREFIX (tests only): name test projects <prefix>_<name>_<time>, not Multicam_...
    args: [
      ...(pythonExe ? [] : ['-3.13']), scriptPath, '--plan', planPath, '--out-dir', outDir,
      ...(baseEnv.MULTICAM_RESOLVE_PREFIX ? ['--prefix', baseEnv.MULTICAM_RESOLVE_PREFIX] : [])
    ],
    env: {
      ...baseEnv,
      RESOLVE_SCRIPT_API,
      RESOLVE_SCRIPT_LIB: join(resolveDir, 'fusionscript.dll'),
      MULTICAM_RESOLVE_EXE: join(resolveDir, 'Resolve.exe'),
      PYTHONPATH: join(RESOLVE_SCRIPT_API, 'Modules'),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1'
    }
  };
}

/** One stdout line of multicam_build.py -> event; null for anything else (Resolve noise...). */
export function parseLine(line: string): BridgeEvent | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  let o: unknown;
  try {
    o = JSON.parse(t);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  if (typeof r.error === 'string') return { kind: 'error', error: r.error };
  if (r.done && typeof r.done === 'object') return { kind: 'done', done: r.done as Extract<BridgeEvent, { kind: 'done' }>['done'] };
  if (typeof r.step === 'string' && typeof r.progress === 'number') {
    return { kind: 'step', step: r.step, progress: Math.min(1, Math.max(0, r.progress)) };
  }
  return null;
}

function defaultScriptPath(): string {
  const candidates = [
    join(__dirname, '../../resolve-bridge/multicam_build.py'), // out/main -> repo root
    join(process.resourcesPath ?? '', 'resolve-bridge/multicam_build.py') // packaged app
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

interface RunOutcome {
  done?: Extract<BridgeEvent, { kind: 'done' }>['done'];
  error?: string;
}

function runBridge(
  spawn: SpawnFn,
  cmd: ReturnType<typeof buildCommand>,
  onStep: (step: string, progress: number) => void
): Promise<RunOutcome> {
  return new Promise((resolve) => {
    let child: ReturnType<SpawnFn>;
    try {
      child = spawn(cmd.command, cmd.args, { env: cmd.env, windowsHide: true });
    } catch (e) {
      resolve({ error: `lancement de Python impossible (${(e as Error).message})` });
      return;
    }
    const out: RunOutcome = {};
    const stderr: string[] = [];
    let settled = false;
    const finish = (r: RunOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ error: 'Resolve ne répond plus (délai de 10 min dépassé)' });
    }, TIMEOUT_MS);

    if (child.stdout) {
      createInterface({ input: child.stdout }).on('line', (line) => {
        const ev = parseLine(line);
        if (!ev) return;
        if (ev.kind === 'step') onStep(ev.step, ev.progress);
        else if (ev.kind === 'error') out.error = ev.error;
        else out.done = ev.done;
      });
    }
    child.stderr?.on('data', (d: Buffer) => {
      stderr.push(d.toString());
      if (stderr.length > 50) stderr.shift();
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      finish({
        error:
          e.code === 'ENOENT'
            ? 'Python introuvable (le lanceur « py » avec Python 3.13 est requis)'
            : `lancement de Python impossible (${e.message})`
      });
    });
    child.on('close', (code: number | null) => {
      if (out.done && code === 0) return finish({ done: out.done });
      if (out.error) return finish({ error: out.error });
      const err = stderr.join('');
      if (code !== null && ACCESS_VIOLATION.includes(code)) {
        return finish({ error: 'Python a planté en chargeant le module Resolve (Python 3.13 requis)' });
      }
      if (/No suitable Python runtime/i.test(err)) {
        return finish({ error: 'Python 3.13 introuvable (installez-le, « py -3.13 » doit fonctionner)' });
      }
      const last = err.trim().split(/\r?\n/).pop();
      finish({ error: `le script Resolve s'est arrêté (code ${code})${last ? ` : ${last}` : ''}` });
    });
  });
}

export function successInstruction(project: string): string {
  return `Projet Resolve « ${project} » créé et vérifié : ouvrez-le dans Resolve.`;
}

export function failureInstruction(cause: string, base: string, otioWritten: boolean): string {
  const fallback = otioWritten
    ? `Repli : importer ${base}.otio via File > Import > Timeline.`
    : `Aucun repli : ${base}.otio n'a pas pu être généré.`;
  return `Échec de l'export Resolve : ${cause.replace(/[.\s]+$/, '')}. ${fallback}`;
}

export function createResolveHandlers(
  ctx: MainContext,
  deps: ResolveDeps = {}
): InvokeHandlers<'export:resolve' | 'export:setResolvePath'> {
  const spawn = deps.spawn ?? nodeSpawn;
  return {
    'export:setResolvePath': async (resolveExe) => {
      const dir = dirname(resolveExe);
      if (!isResolveDir(dir)) {
        return { ok: false, message: "Ce dossier ne contient pas DaVinci Resolve : choisissez le fichier Resolve.exe de son dossier d'installation." };
      }
      await mkdir(ctx.paths.appData, { recursive: true });
      await writeFile(settingsPath(ctx), JSON.stringify({ ...readSettings(ctx), resolveDir: dir }, null, 2), 'utf8');
      return { ok: true, message: 'DaVinci Resolve trouvé.' };
    },

    'export:resolve': async (plan): Promise<ExportResult> => {
      const folder = exportFolder(plan);
      const base = exportBaseName(plan.name);
      const planPath = join(folder, `${base}.plan.json`);
      const send = (step: string, progress: number): void =>
        ctx.send('export:progress', { step, progress });

      send('Écriture du plan', 0);
      await mkdir(folder, { recursive: true });
      await writeFile(planPath, JSON.stringify(plan, null, 2), 'utf8');

      send("Écriture de l'OTIO", 0.01);
      let otioWritten = false;
      try {
        await writeFile(join(folder, `${base}.otio`), toOtio(plan), 'utf8');
        otioWritten = true;
      } catch {
        // toOtio may still be a stub: the Resolve script does not need the OTIO.
      }

      const resolveDir = deps.resolveDir !== undefined ? deps.resolveDir : findResolveDir(readSettings(ctx).resolveDir);
      if (!resolveDir) {
        send('Resolve introuvable', 1);
        return {
          folder,
          needsResolve: true,
          instruction: otioWritten
            ? `DaVinci Resolve est introuvable sur cet ordinateur. Indiquez où il est installé, ou importez ${base}.otio dans Resolve (File > Import > Timeline).`
            : 'DaVinci Resolve est introuvable sur cet ordinateur. Indiquez où il est installé.'
        };
      }
      const cmd = buildCommand(deps.scriptPath ?? defaultScriptPath(), planPath, folder, process.env, bundledPython(), resolveDir);
      const r = await runBridge(spawn, cmd, send);
      if (r.done) {
        send('Terminé', 1);
        return { folder, instruction: successInstruction(r.done.project) };
      }
      send('Échec', 1);
      return { folder, instruction: failureInstruction(r.error ?? 'cause inconnue', base, otioWritten) };
    }
  };
}
