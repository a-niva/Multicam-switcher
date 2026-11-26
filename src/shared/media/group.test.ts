import { describe, expect, it } from 'vitest';
import { makeProject } from '../../../test/helpers';
import { groupFiles, namePrefix, planImport, refusedMessage, sortCameraFiles, type ImportFile } from './group';

const names = (fs: ImportFile[]) => fs.map((f) => f.path.split('\\').pop());

describe('groupFiles', () => {
  it('keeps DCIM\\100CANON and DCIM\\101CANON as one camera, named after the card folder', () => {
    const { groups } = groupFiles([
      { path: 'D:\\Concert\\Canon\\DCIM\\100CANON\\MVI_0998.MP4' },
      { path: 'D:\\Concert\\Canon\\DCIM\\101CANON\\MVI_0001.MP4' },
      { path: 'D:\\Concert\\Sony\\PRIVATE\\M4ROOT\\CLIP\\C0001.MP4' }
    ]);
    expect(groups.map((g) => [g.label, g.files.length])).toEqual([
      ['Canon', 2],
      ['Sony', 1]
    ]);
  });

  it('1. one camera per parent folder (card folders)', () => {
    const { rule, groups } = groupFiles([
      { path: 'D:\\Concert\\cam2\\C0002.MP4' },
      { path: 'D:\\Concert\\cam1\\C0001.MP4' },
      { path: 'D:\\Concert\\cam2\\C0001.MP4' },
      { path: 'D:\\Concert\\Cam1\\C0002.MP4' } // same folder, other case
    ]);
    expect(rule).toBe('folder');
    expect(groups.map((g) => g.label)).toEqual(['cam1', 'cam2']);
    expect(names(groups[0].files)).toEqual(['C0001.MP4', 'C0002.MP4']);
    expect(names(groups[1].files)).toEqual(['C0001.MP4', 'C0002.MP4']);
  });

  it('2. all in one folder: by camera model read in the file', () => {
    const { rule, groups } = groupFiles([
      { path: 'D:\\Rushes\\A.MP4', camera: 'Sony XAVC' },
      { path: 'D:\\Rushes\\B.MP4', camera: 'Canon' },
      { path: 'D:\\Rushes\\C.MP4', camera: 'Sony XAVC' }
    ]);
    expect(rule).toBe('camera');
    expect(groups.map((g) => [g.label, names(g.files)])).toEqual([
      ['Canon', ['B.MP4']],
      ['Sony XAVC', ['A.MP4', 'C.MP4']]
    ]);
  });

  it('3. same folder and same camera: by name prefix (letters before the digits)', () => {
    expect(namePrefix('D:\\x\\C0001.MP4')).toBe('C');
    expect(namePrefix('MVI_0137.MP4')).toBe('MVI_');
    expect(namePrefix('gx010042.mp4')).toBe('GX');
    const { rule, groups } = groupFiles([
      { path: 'D:\\Rushes\\MVI_0002.MP4' },
      { path: 'D:\\Rushes\\C0001.MP4' },
      { path: 'D:\\Rushes\\MVI_0001.MP4' },
      { path: 'D:\\Rushes\\C0002.MP4' }
    ]);
    expect(rule).toBe('prefix');
    expect(groups.map((g) => [g.label, names(g.files)])).toEqual([
      ['C', ['C0001.MP4', 'C0002.MP4']],
      ['MVI_', ['MVI_0001.MP4', 'MVI_0002.MP4']]
    ]);
  });

  it('nothing tells them apart: one camera', () => {
    const { rule, groups } = groupFiles([{ path: 'D:\\Sony\\C0002.MP4' }, { path: 'D:\\Sony\\C0001.MP4' }]);
    expect(rule).toBe('single');
    expect(groups).toHaveLength(1);
    expect(names(groups[0].files)).toEqual(['C0001.MP4', 'C0002.MP4']);
  });
});

describe('sortCameraFiles', () => {
  it('orders by creation date, then by name; undated files last', () => {
    const files = sortCameraFiles([
      { path: 'C0001.MP4', createdAt: '2026-10-04T18:40:00Z' },
      { path: 'C0003.MP4' },
      { path: 'C0002.MP4', createdAt: '2026-10-04T18:20:00Z' },
      { path: 'C0010.MP4' }
    ]);
    expect(names(files)).toEqual(['C0002.MP4', 'C0001.MP4', 'C0003.MP4', 'C0010.MP4']);
  });
});

describe('planImport', () => {
  const folders = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `D:\\Concert\\cam${i + 1}\\C0001.MP4` }));

  it('gives each group the next free angle', () => {
    const plan = planImport(null, folders(3));
    expect(plan.assignments.map((a) => [a.angle, a.label])).toEqual([[1, 'cam1'], [2, 'cam2'], [3, 'cam3']]);
    expect(plan.refused).toEqual([]);
  });

  it('refuses the groups beyond 4 cameras, with a clear sentence', () => {
    const plan = planImport(null, [...folders(5), { path: 'D:\\Concert\\cam6\\C0001.MP4' }, { path: 'D:\\Concert\\cam6\\C0002.MP4' }]);
    expect(plan.assignments.map((a) => a.angle)).toEqual([1, 2, 3, 4]);
    expect(plan.refused.map((g) => g.label)).toEqual(['cam5', 'cam6']);
    expect(refusedMessage(plan.refused)).toBe(
      "4 caméras au maximum : « cam5 » (1 clip), « cam6 » (2 clips) n'ont pas été importés."
    );
    expect(refusedMessage(plan.refused.slice(0, 1))).toBe("4 caméras au maximum : « cam5 » (1 clip) n'a pas été importé.");
    expect(refusedMessage([])).toBeNull();
  });

  it('adds files of a known camera to its angle, others to free angles', () => {
    const project = makeProject({
      angles: [
        { id: 1, media: { path: 'D:\\Concert\\cam1\\C0001.MP4' } },
        { id: 2, media: { path: 'D:\\Concert\\cam2\\MVI_0001.MP4', camera: 'Canon' } }
      ]
    });
    const plan = planImport(project, [
      { path: 'D:\\Concert\\cam1\\C0002.MP4' },
      { path: 'D:\\Concert\\cam2\\MVI_0002.MP4', camera: 'Canon' },
      { path: 'D:\\Concert\\cam3\\GX010001.MP4' }
    ]);
    expect(plan.assignments.map((a) => [a.angle, names(a.files)])).toEqual([
      [1, ['C0002.MP4']],
      [2, ['MVI_0002.MP4']],
      [3, ['GX010001.MP4']]
    ]);
  });

  it('never joins a camera of another model, even in the same folder', () => {
    const project = makeProject({ angles: [{ id: 1, media: { path: 'D:\\R\\C0001.MP4', camera: 'Sony XAVC' } }] });
    const plan = planImport(project, [{ path: 'D:\\R\\MVI_0001.MP4', camera: 'Canon' }]);
    expect(plan.assignments.map((a) => a.angle)).toEqual([2]);
  });

  it('a drop on a camera track puts every file on that camera', () => {
    const plan = planImport(makeProject({ angles: 2 }), folders(3), 2);
    expect(plan.assignments).toHaveLength(1);
    expect(plan.assignments[0].angle).toBe(2);
    expect(plan.assignments[0].files).toHaveLength(3);
  });
});
