import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import { loadLastProject, projectFileName, saveProject } from './handlers';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mcam-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('project files', () => {
  it('returns null when nothing was saved', async () => {
    expect(await loadLastProject(join(dir, 'missing'))).toBeNull();
  });

  it('saves and reloads the most recent project', async () => {
    const a = makeProject({ name: 'Concert_2611', angles: 2 });
    const b = makeProject({ name: 'Mariage', angles: 3 });
    const fa = await saveProject(dir, a);
    const fb = await saveProject(dir, b);
    const now = Date.now() / 1000;
    await utimes(fa, now, now);
    await utimes(fb, now - 100, now - 100);
    expect(await loadLastProject(dir)).toEqual(a);
  });

  it('skips corrupt files', async () => {
    const a = makeProject({ name: 'ok' });
    await saveProject(dir, a);
    const bad = join(dir, 'bad.mcam.json');
    await writeFile(bad, '{not json');
    const future = Date.now() / 1000 + 100;
    await utimes(bad, future, future);
    expect(await loadLastProject(dir)).toEqual(a);
  });

  it('migrates a version 1 project file on load', async () => {
    const v2 = makeProject({ name: 'Ancien', angles: 2, offsets: [0, 37] });
    const v1 = {
      ...v2,
      version: 1,
      angles: v2.angles.map((a) => {
        const { id: _clipId, ...clip } = a.clips[0];
        return { id: a.id, ...clip };
      })
    };
    await writeFile(join(dir, 'Ancien.mcam.json'), JSON.stringify(v1));
    expect(await loadLastProject(dir)).toEqual(v2); // makeProject ids are a<angle>c1, like the migration
  });

  it('sanitizes file names', () => {
    expect(projectFileName('a/b:c')).toBe('a_b_c.mcam.json');
    expect(projectFileName('')).toBe('Projet.mcam.json');
  });
});
