import type { Asset } from '@rowboat/spaces-protocol';

// The Files screen browses one folder at a time (2026-12-22, #1744's browse
// mode, issue #1799): a folder's subfolders, then its files, with a crumb
// (Files › qa › code-block-copy) to climb back up. Folders are only path
// prefixes, so a folder row is counted from the files under it. The folder
// rides the route, as the web's …/files/<folder> does, so a link lands in it.

/** A subfolder of the folder being browsed. */
export interface FolderRow {
  path: string;
  name: string;
  /** Live files inside it, at any depth. */
  fileCount: number;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** The folder's direct children: subfolders, then files, each by name. Trash entries are left out. */
export function folderListing<T extends Pick<Asset, 'path' | 'state'>>(entries: T[], folder: string): { folders: FolderRow[]; files: T[] } {
  const prefix = folder ? `${folder}/` : '';
  const folders = new Map<string, FolderRow>();
  const files: T[] = [];
  for (const entry of entries) {
    if (entry.state || !entry.path.startsWith(prefix)) continue;
    const rest = entry.path.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash < 0) {
      files.push(entry);
      continue;
    }
    const name = rest.slice(0, slash);
    const known = folders.get(name);
    if (known) known.fileCount += 1;
    else folders.set(name, { path: `${prefix}${name}`, name, fileCount: 1 });
  }
  return {
    folders: [...folders.values()].sort((a, b) => byName(a.name, b.name)),
    files: files.sort((a, b) => byName(a.path, b.path)),
  };
}

export const fileCountLabel = (n: number) => (n === 1 ? '1 file' : `${n} files`);

/** "qa/code-block-copy" → Files, qa, code-block-copy; each part opens its folder. */
export function folderCrumbs(folder: string): { label: string; folder: string }[] {
  const parts = folder.split('/').filter(Boolean);
  return [{ label: 'Files', folder: '' }, ...parts.map((label, i) => ({ label, folder: parts.slice(0, i + 1).join('/') }))];
}

/**
 * How many screens to pop to get back to the Files screen showing `folder`,
 * or null when the stack holds no such screen (a deep link landed straight in
 * a subfolder), and the caller pushes it instead. Back on the phone is the
 * web's Back: each folder you opened is its own screen.
 */
export function popsToFolder(
  routes: readonly { name: string; params?: object }[],
  index: number,
  space: string,
  folder: string,
): number | null {
  for (let i = index; i >= 0; i--) {
    const route = routes[i];
    if (route?.name !== 'files') continue;
    const params = (route.params ?? {}) as { space?: string; folder?: string };
    if (params.space === space && (params.folder ?? '') === folder) return index - i;
  }
  return null;
}

/** The folder a link's path names after …/files: one segment per level, each URL-decoded. */
export function folderFromLink(segments: readonly string[]): string {
  return segments
    .map((s) => {
      try { return decodeURIComponent(s); } catch { return s; }
    })
    .filter(Boolean)
    .join('/');
}
