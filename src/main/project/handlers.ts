// project:* channels (W0, complete). Projects are plain JSON files:
// %APPDATA%\MulticamSwitcher\projects\<name>.mcam.json

import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InvokeHandlers, MainContext } from '../../shared/ipc';
import type { Project } from '../../shared/types';

export const PROJECT_EXT = '.mcam.json';

/** Project name -> safe Windows file name (without extension). */
export function projectFileName(name: string): string {
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  return (safe || 'Projet') + PROJECT_EXT;
}

/** Atomic write: temp file then rename. */
export async function saveProject(dir: string, project: Project): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, projectFileName(project.name));
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(project, null, 2), 'utf8');
  await rename(tmp, file);
  return file;
}

function isProject(v: unknown): v is Project {
  const p = v as Project;
  return (
    !!p &&
    p.version === 1 &&
    typeof p.name === 'string' &&
    Array.isArray(p.angles) &&
    Array.isArray(p.cuts) &&
    typeof p.fps?.num === 'number' &&
    typeof p.fps?.den === 'number'
  );
}

/** Most recently modified valid project in `dir`, or null. Unreadable files are skipped. */
export async function loadLastProject(dir: string): Promise<Project | null> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(PROJECT_EXT));
  } catch {
    return null;
  }
  const dated = await Promise.all(
    names.map(async (n) => {
      const file = join(dir, n);
      try {
        return { file, mtime: (await stat(file)).mtimeMs };
      } catch {
        return null;
      }
    })
  );
  const sorted = dated
    .filter((d): d is { file: string; mtime: number } => d !== null)
    .sort((a, b) => b.mtime - a.mtime);
  for (const { file } of sorted) {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (isProject(parsed)) return parsed;
    } catch {
      // corrupt file: try the next one
    }
  }
  return null;
}

export function createProjectHandlers(ctx: MainContext): InvokeHandlers<'project:save' | 'project:loadLast'> {
  return {
    'project:save': async (project) => {
      await saveProject(ctx.paths.projects, project);
    },
    'project:loadLast': () => loadLastProject(ctx.paths.projects)
  };
}
