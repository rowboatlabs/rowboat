import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../knowledge/file-lock.js';

/**
 * Change a text file from what it holds now: the read, the change and the write
 * share the file's lock, so nothing written in between is lost (2026-12-27,
 * safe note saves). `change` gets null for a missing file, and returns null to
 * leave the file as it is. Keep it short: everyone else's writes wait for it.
 */
export async function updateTextFile(
  absPath: string,
  change: (current: string | null) => string | null | Promise<string | null>,
): Promise<void> {
  await withFileLock(absPath, async () => {
    const current = await fs.readFile(absPath, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    const next = await change(current);
    if (next === null || next === current) return;
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    const tempPath = `${absPath}.tmp.${Date.now()}${Math.random().toString(36).slice(2)}`;
    await fs.writeFile(tempPath, next, 'utf8');
    await fs.rename(tempPath, absPath);
  });
}
