import { diffArrays } from 'diff'
import { joinFrontmatter, splitFrontmatter } from '@/lib/frontmatter'

// A three-way merge by line for notes (2026-12-27, safe note saves). `base` is
// the text both sides started from. Every edit that only one side made is
// kept. Where both changed the same lines, the user's (`mine`) win.

/** Lines [from, to) of the base became `lines`. from === to is an insertion. */
type Hunk = { from: number; to: number; lines: string[]; mine: boolean }

function hunksOf(base: string[], next: string[], mine: boolean): Hunk[] {
  const hunks: Hunk[] = []
  let at = 0
  let open: Hunk | null = null
  for (const part of diffArrays(base, next)) {
    if (!part.added && !part.removed) {
      at += part.value.length
      open = null
      continue
    }
    if (!open) hunks.push(open = { from: at, to: at, lines: [], mine })
    if (part.removed) open.to = at += part.value.length
    else open.lines.push(...part.value)
  }
  // Neighbouring lines rewritten one for one are separate edits: an agent that
  // ticks three boxes only clashes on the one the user also touched.
  return hunks.flatMap((hunk) => hunk.to - hunk.from > 1 && hunk.lines.length === hunk.to - hunk.from
    ? hunk.lines.map((line, i) => ({ from: hunk.from + i, to: hunk.from + i + 1, lines: [line], mine }))
    : [hunk])
}

const sameLines = (a: string[], b: string[]) => a.length === b.length && a.every((line, i) => line === b[i])
const ink = (lines: string[]) => lines.join('').replace(/\s/g, '')

export function mergeLines(base: string, mine: string, theirs: string): string {
  if (theirs === base || theirs === mine) return mine
  if (mine === base) return theirs

  // The editor drops the file's last newline, which would read as an edit at
  // the very place an agent appends.
  const withoutEnd = (text: string) => text.replace(/\s+$/, '')
  const lines = withoutEnd(base).split('\n')
  const hunks = [
    ...hunksOf(lines, withoutEnd(mine).split('\n'), true),
    ...hunksOf(lines, withoutEnd(theirs).split('\n'), false),
  ].sort((a, b) => a.from - b.from || a.to - b.to || Number(b.mine) - Number(a.mine))

  const out: string[] = []
  let at = 0
  for (let i = 0; i < hunks.length;) {
    // Hunks that touch the same base lines are settled together. Edits that
    // only meet at a line boundary don't clash: typing on the last line while
    // an agent appends after it keeps both.
    const from = hunks[i].from
    let to = hunks[i].to
    const group = [hunks[i++]]
    while (i < hunks.length && hunks[i].from < to) {
      to = Math.max(to, hunks[i].to)
      group.push(hunks[i++])
    }
    const next = hunks[i]
    if (from === to && next && next.from === from && next.to === to && sameLines(group[0].lines, next.lines)) i++ // Both inserted the same.

    const render = (side: Hunk[]) => {
      const text: string[] = []
      let p = from
      for (const hunk of side) {
        text.push(...lines.slice(p, hunk.from), ...hunk.lines)
        p = hunk.to
      }
      return [...text, ...lines.slice(p, to)]
    }
    const ours = group.filter((hunk) => hunk.mine)
    const others = group.filter((hunk) => !hunk.mine)
    // The editor re-spaces lines nobody edited when it saves; that is not a
    // user's edit, so it never beats a real one.
    const userEdited = ours.length > 0 && (others.length === 0 || ink(render(ours)) !== ink(lines.slice(from, to)))
    out.push(...lines.slice(at, from), ...render(userEdited ? ours : others))
    at = to
  }
  out.push(...lines.slice(at))
  return out.join('\n') + mine.slice(withoutEnd(mine).length)
}

/** Raw frontmatter blocks (or none), merged so the result never holds two. */
export function mergeFrontmatter(base: string | null, mine: string | null, theirs: string | null): string | null {
  if (mine === base) return theirs
  if (theirs === base || theirs === null || mine === null || base === null) return mine
  return mergeLines(base, mine, theirs)
}

/** Whole notes, frontmatter and body each merged on their own. */
export function mergeNote(base: string, mine: string, theirs: string): string {
  const [b, m, t] = [base, mine, theirs].map(splitFrontmatter)
  return joinFrontmatter(mergeFrontmatter(b.raw, m.raw, t.raw), mergeLines(b.body, m.body, t.body))
}
