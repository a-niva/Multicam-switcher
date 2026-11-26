// ffmpeg / ffprobe location and a small process runner.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const FALLBACK_DIR = 'C:\\ffmpeg\\bin';
const resolved = new Map<string, string>();

/**
 * Absolute path of ffmpeg/ffprobe: copy bundled with the portable app (resources\ffmpeg),
 * then PATH, then C:\ffmpeg\bin, else the bare name.
 */
export function toolPath(name: 'ffmpeg' | 'ffprobe'): string {
  const cached = resolved.get(name);
  if (cached) return cached;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const bundled = process.resourcesPath ? [join(process.resourcesPath, 'ffmpeg')] : [];
  const dirs = [...bundled, ...(process.env.PATH ?? '').split(delimiter).filter(Boolean), FALLBACK_DIR];
  const found = dirs.map((d) => join(d.replace(/^"|"$/g, ''), exe)).find((p) => existsSync(p)) ?? name;
  resolved.set(name, found);
  return found;
}

export interface RunResult {
  code: number;
  stdout: string;
  /** Last few KB of stderr (ffmpeg error messages). */
  stderr: string;
}

/**
 * Runs a tool to completion. If `onLine` is given, stdout is streamed line by line
 * (ffmpeg `-progress pipe:1`) instead of being collected. Rejects only if the process
 * cannot be started (e.g. ffmpeg not installed).
 */
export function run(cmd: string, args: string[], onLine?: (line: string) => void): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let partial = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (!onLine) {
        stdout += chunk;
        return;
      }
      partial += chunk;
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() ?? '';
      lines.forEach(onLine);
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (onLine && partial) onLine(partial);
      resolvePromise({ code: code ?? -1, stdout, stderr: stderr.trim() });
    });
  });
}
