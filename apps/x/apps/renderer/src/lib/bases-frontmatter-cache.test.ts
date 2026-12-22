import { describe, expect, it } from 'vitest'
import { pruneFrontmatterCache, staleFrontmatterPaths, type CachedFrontmatter } from './bases-frontmatter-cache'

// Bases reads only the notes that are new or changed (sprint B2).
describe('the Bases frontmatter cache', () => {
  const cache = () => new Map<string, CachedFrontmatter>([
    ['knowledge/a.md', { mtimeMs: 1, fields: { type: 'person' } }],
    ['knowledge/b.md', { mtimeMs: 5, fields: {} }],
  ])

  it('reads new notes and ones whose mtime moved, and nothing else', () => {
    const notes = [{ path: 'knowledge/a.md', mtimeMs: 1 }, { path: 'knowledge/b.md', mtimeMs: 6 }, { path: 'knowledge/c.md', mtimeMs: 1 }]
    expect(staleFrontmatterPaths(notes, cache())).toEqual(['knowledge/b.md', 'knowledge/c.md'])
    expect(staleFrontmatterPaths(notes.slice(0, 1), cache())).toEqual([])
  })

  it('forgets notes that left the tree', () => {
    const c = cache()
    pruneFrontmatterCache(c, [{ path: 'knowledge/b.md' }])
    expect([...c.keys()]).toEqual(['knowledge/b.md'])
  })
})
