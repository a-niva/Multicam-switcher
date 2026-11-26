// Import: dropped files -> cameras (angles). Pure, shared by the store and its tests.
//
// Grouping of a set of files, first rule that separates them:
//   1. by parent folder (one folder per camera, e.g. the card folders);
//   2. all in one folder: by camera signature read by ffprobe (MediaInfo.camera);
//   3. otherwise by name prefix, the letters before the digits (C0001 / MVI_0001 / GX010001).
// Clips of a camera are ordered by creation date (creation_time tag), then by name.

import type { Angle, AngleId, Project } from '../types';
import { ANGLE_IDS } from '../types';

export interface ImportFile {
  path: string;
  camera?: string;
  createdAt?: string;
}

export interface FileGroup {
  /** Short name shown to the user (folder name, camera, or name prefix). */
  label: string;
  files: ImportFile[];
  folder?: string;
  camera?: string;
  prefix?: string;
}

export type GroupRule = 'folder' | 'camera' | 'prefix' | 'single';

/** DCF sub-folders that cameras create on their own (100CANON, 101CANON, 100MSDCF, 101_PANA...). */
const DCF_SUBFOLDER = /^\d{3}[A-Z0-9_]{5}$/i;

/**
 * Folders of the file's camera: its parent folders, without a trailing DCF sub-folder, so that
 * DCIM\100CANON and DCIM\101CANON (one camera that rolled over to a new folder) stay together.
 */
function cameraFolders(path: string): string[] {
  const parts = path.replace(/\//g, '\\').split('\\');
  parts.pop();
  if (parts.length > 1 && DCF_SUBFOLDER.test(parts[parts.length - 1])) parts.pop();
  return parts;
}

/** Camera folder, lower case, "\" separators (Windows paths are case-insensitive). */
export function folderKey(path: string): string {
  return cameraFolders(path).join('\\').toLowerCase();
}

/** Folders a camera creates itself on its card (Canon DCIM, Sony PRIVATE\M4ROOT\CLIP, AVCHD...). */
const CARD_FOLDERS = new Set(['DCIM', 'PRIVATE', 'M4ROOT', 'CLIP', 'AVCHD', 'BDMV', 'STREAM', 'XDROOT', 'CONTENTS', 'VIDEO']);

/**
 * Name shown for a camera: the first folder above the card's own folders, e.g. "Canon" for
 * Canon\DCIM\100CANON and "Sony" for Sony\PRIVATE\M4ROOT\CLIP; else the parent folder.
 */
export function folderName(path: string): string {
  const parts = cameraFolders(path);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (!p || p.endsWith(':')) break;
    if (!CARD_FOLDERS.has(p.toUpperCase())) return p;
  }
  return parts[parts.length - 1] ?? '';
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Letters before the digits of the file name, upper case: "C0001.MP4" -> "C", "MVI_0137.MP4" -> "MVI_". */
export function namePrefix(path: string): string {
  const name = baseName(path).replace(/\.[^.]*$/, '');
  return (/^[^\d]*/.exec(name)?.[0] ?? '').toUpperCase();
}

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

/** Clip order inside a camera: creation date, then name. Files without a date come last. */
export function sortCameraFiles<T extends ImportFile>(files: T[]): T[] {
  return [...files].sort((a, b) => {
    const da = a.createdAt ? Date.parse(a.createdAt) : NaN;
    const db = b.createdAt ? Date.parse(b.createdAt) : NaN;
    const ka = Number.isFinite(da) ? da : Infinity;
    const kb = Number.isFinite(db) ? db : Infinity;
    if (ka !== kb) return ka < kb ? -1 : 1;
    return collator.compare(baseName(a.path), baseName(b.path));
  });
}

/** The value shared by every item, or undefined if they differ (or none has it). */
function uniform(values: (string | undefined)[]): string | undefined {
  const first = values[0];
  return first !== undefined && values.every((v) => v === first) ? first : undefined;
}

function makeGroup(files: ImportFile[], label: string): FileGroup {
  const g: FileGroup = { label, files: sortCameraFiles(files) };
  const folder = uniform(files.map((f) => folderKey(f.path)));
  const camera = uniform(files.map((f) => f.camera));
  const prefix = uniform(files.map((f) => namePrefix(f.path)));
  if (folder !== undefined) g.folder = folder;
  if (camera !== undefined) g.camera = camera;
  if (prefix !== undefined) g.prefix = prefix;
  return g;
}

function splitBy(files: ImportFile[], key: (f: ImportFile) => string, label: (f: ImportFile) => string): FileGroup[] {
  const map = new Map<string, ImportFile[]>();
  for (const f of files) map.set(key(f), [...(map.get(key(f)) ?? []), f]);
  return [...map.values()]
    .map((fs) => makeGroup(fs, label(fs[0])))
    .sort((a, b) => collator.compare(a.label, b.label));
}

/** Groups files into cameras (see the rules at the top). */
export function groupFiles(files: ImportFile[]): { rule: GroupRule; groups: FileGroup[] } {
  if (files.length === 0) return { rule: 'single', groups: [] };
  const folders = new Set(files.map((f) => folderKey(f.path)));
  if (folders.size > 1) {
    return {
      rule: 'folder',
      groups: splitBy(files, (f) => folderKey(f.path), (f) => folderName(f.path) || f.path)
    };
  }
  const cameras = new Set(files.map((f) => f.camera ?? ''));
  if (cameras.size > 1) {
    return { rule: 'camera', groups: splitBy(files, (f) => f.camera ?? '', (f) => f.camera || 'caméra inconnue') };
  }
  const prefixes = new Set(files.map((f) => namePrefix(f.path)));
  if (prefixes.size > 1) {
    return { rule: 'prefix', groups: splitBy(files, (f) => namePrefix(f.path), (f) => namePrefix(f.path) || baseName(f.path)) };
  }
  const only = makeGroup(files, folderName(files[0].path) || 'caméra');
  return { rule: 'single', groups: [only] };
}

/** Signature of an existing angle, from its clips (same fields as FileGroup). */
function angleSignature(a: Angle): { folder?: string; camera?: string; prefix?: string } {
  const files = a.clips.map((c) => ({ path: c.media.path, camera: c.media.camera }));
  return makeGroup(files, '');
}

/**
 * Score of putting group `g` on existing angle `a`: -1 if they contradict (different camera
 * or different name prefix), else the number of shared fields (folder, camera, prefix), 0 = no link.
 */
function matchScore(g: FileGroup, a: Angle): number {
  const s = angleSignature(a);
  if (g.camera !== undefined && s.camera !== undefined && g.camera !== s.camera) return -1;
  if (g.prefix !== undefined && s.prefix !== undefined && g.prefix !== s.prefix) return -1;
  const linked = (g.folder !== undefined && g.folder === s.folder) || (g.camera !== undefined && g.camera === s.camera);
  if (!linked) return 0;
  return [g.folder === s.folder, g.camera === s.camera, g.prefix === s.prefix].filter(Boolean).length;
}

export interface ImportPlan {
  assignments: { angle: AngleId; files: ImportFile[]; label: string }[];
  /** Groups beyond the 4th camera, not imported. */
  refused: FileGroup[];
}

/**
 * Where each dropped file goes. With `target` (drop on a camera track), every file joins that
 * angle. Otherwise files are grouped (groupFiles); a group joins the existing angle it clearly
 * belongs to (same folder or camera, best unique match), else the next free angle; groups left
 * without a free angle are refused.
 */
export function planImport(project: Pick<Project, 'angles'> | null, files: ImportFile[], target?: AngleId): ImportPlan {
  if (files.length === 0) return { assignments: [], refused: [] };
  if (target !== undefined) {
    return { assignments: [{ angle: target, files: sortCameraFiles(files), label: `caméra ${target}` }], refused: [] };
  }
  const angles = project?.angles.filter((a) => a.clips.length > 0) ?? [];
  const used = new Set<AngleId>(angles.map((a) => a.id));
  const assignments: ImportPlan['assignments'] = [];
  const refused: FileGroup[] = [];
  for (const g of groupFiles(files).groups) {
    const scores = angles.map((a) => ({ id: a.id, score: matchScore(g, a) })).filter((x) => x.score > 0);
    const top = Math.max(0, ...scores.map((x) => x.score));
    const best = scores.filter((x) => x.score === top);
    let angle: AngleId | undefined = best.length === 1 ? best[0].id : undefined;
    if (angle === undefined) {
      angle = ANGLE_IDS.find((id) => !used.has(id));
      if (angle !== undefined) used.add(angle);
    }
    if (angle === undefined) {
      refused.push(g);
      continue;
    }
    const prev = assignments.find((x) => x.angle === angle);
    if (prev) prev.files = sortCameraFiles([...prev.files, ...g.files]);
    else assignments.push({ angle, files: g.files, label: g.label });
  }
  return { assignments: assignments.sort((a, b) => a.angle - b.angle), refused };
}

/** One French sentence for the refused groups, or null. */
export function refusedMessage(refused: FileGroup[]): string | null {
  if (refused.length === 0) return null;
  const list = refused.map((g) => `« ${g.label} » (${g.files.length} clip${g.files.length > 1 ? 's' : ''})`).join(', ');
  return refused.length === 1
    ? `4 caméras au maximum : ${list} n'a pas été importé.`
    : `4 caméras au maximum : ${list} n'ont pas été importés.`;
}
