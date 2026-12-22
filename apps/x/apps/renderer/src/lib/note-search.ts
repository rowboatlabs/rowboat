import type { NoteEntry } from '@x/shared/dist/note-index.js'
import { normalize, scoreNormalized, splitWords } from '@/lib/command-palette/rank'

// Ranked, fuzzy note lookup over the note index (B3, 2026-12-22), shared by
// the editor's [[ menu and ⌘K. It uses the palette's scorer (exact > prefix >
// word start > substring > subsequence) over what a person remembers a note
// by, in this order: its title, file name and aliases at full weight, then its
// folder path, then its headings, each tier discounted so a title hit always
// beats a heading hit. Each note's texts are normalized once and cached
// against the entry, which the index replaces only when the note changes.

const HEADINGS_SEARCHED = 30
const PATH_WEIGHT = 0.7
const HEADING_WEIGHT = 0.5

interface Text {
    t: string
    words: string[]
}

interface Prepared {
    primary: Text[]
    path: Text
    headings: Text[]
}

const text = (raw: string): Text => {
    const t = normalize(raw)
    return { t, words: splitWords(t) }
}

const prepared = new WeakMap<NoteEntry, Prepared>()
const bare = new Map<string, Prepared>()

const fileName = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/i, '')
const relative = (path: string) => (path.startsWith('knowledge/') ? path.slice('knowledge/'.length) : path)

function prepare(path: string, note: NoteEntry | undefined): Prepared {
    if (note) {
        const hit = prepared.get(note)
        if (hit) return hit
    } else {
        const hit = bare.get(path)
        if (hit) return hit
    }
    const primary = [...new Set([note?.title ?? '', fileName(path), ...(note?.aliases ?? [])].map(normalize).filter(Boolean))]
    const out: Prepared = {
        primary: primary.map(text),
        path: text(relative(path).replace(/\.md$/i, '')),
        headings: (note?.headings ?? []).slice(0, HEADINGS_SEARCHED).map(text),
    }
    if (note) prepared.set(note, out)
    else {
        // Paths without an entry yet (the index still loading); bounded so renames don't pile up.
        if (bare.size > 20_000) bare.clear()
        bare.set(path, out)
    }
    return out
}

export type NoteMatchField = 'title' | 'path' | 'heading'

export interface NoteMatch {
    /** As the caller passed it. */
    path: string
    score: number
    field: NoteMatchField
    /** The heading that matched, when it was a heading. */
    heading?: string
}

/** How well one note answers a query already normalized; 0 for no match. */
export function scoreNote(q: string, path: string, note: NoteEntry | undefined): { score: number; field: NoteMatchField; heading?: string } {
    const p = prepare(path, note)
    let best = 0
    for (const x of p.primary) best = Math.max(best, scoreNormalized(q, x.t, x.words))
    if (best >= 60) return { score: best, field: 'title' }
    let field: NoteMatchField = 'title'
    const byPath = scoreNormalized(q, p.path.t, p.path.words) * PATH_WEIGHT
    if (byPath > best) {
        best = byPath
        field = 'path'
    }
    let heading: string | undefined
    p.headings.forEach((h, i) => {
        const s = scoreNormalized(q, h.t, h.words) * HEADING_WEIGHT
        if (s > best) {
            best = s
            field = 'heading'
            heading = note?.headings[i]
        }
    })
    return { score: best, field, heading }
}

/**
 * Rank `paths` for `query`. Paths may be workspace paths (`knowledge/A.md`)
 * or knowledge-relative ones (`A.md`); `notes` is keyed by workspace path.
 * Ties keep the caller's order, so a recent-first list stays recent-first.
 */
export function rankNotes(
    query: string,
    paths: readonly string[],
    notes: ReadonlyMap<string, NoteEntry> | undefined,
    limit = Infinity,
): NoteMatch[] {
    const q = normalize(query)
    if (!q) return paths.slice(0, limit).map((path) => ({ path, score: 0, field: 'title' }))
    const out: (NoteMatch & { order: number })[] = []
    paths.forEach((path, order) => {
        const key = path.startsWith('knowledge/') ? path : `knowledge/${path}`
        const m = scoreNote(q, key, notes?.get(key))
        if (m.score > 0) out.push({ path, order, ...m })
    })
    out.sort((a, b) => b.score - a.score || a.order - b.order)
    return out.slice(0, limit).map((m): NoteMatch => ({ path: m.path, score: m.score, field: m.field, ...(m.heading ? { heading: m.heading } : {}) }))
}
