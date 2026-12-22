// Bases reads every note's frontmatter for its columns. It re-read all of them
// whenever the tree changed at all, so any note's save, or any watcher event
// before sprint B2, re-read the whole Brain. The fields are now kept per path
// with the mtime they were read at, and only a note that is new or whose mtime
// moved is read again (2026-12-22, Brain & Todo sprint B2).

export type FrontmatterFields = Record<string, string | string[]>

export interface CachedFrontmatter {
  mtimeMs: number
  fields: FrontmatterFields
}

/** The notes to (re)read: new ones, and ones whose mtime is not the one read. */
export function staleFrontmatterPaths(
  notes: readonly { path: string; mtimeMs: number }[],
  cache: ReadonlyMap<string, CachedFrontmatter>,
): string[] {
  return notes.filter((n) => cache.get(n.path)?.mtimeMs !== n.mtimeMs).map((n) => n.path)
}

/** Forget notes that are no longer in the tree (deleted, moved). */
export function pruneFrontmatterCache(
  cache: Map<string, CachedFrontmatter>,
  notes: readonly { path: string }[],
): void {
  const live = new Set(notes.map((n) => n.path))
  for (const path of [...cache.keys()]) if (!live.has(path)) cache.delete(path)
}
