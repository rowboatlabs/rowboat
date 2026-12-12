import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WRITE_VERB } from '@/lib/say-failed'

// The kit boundary (2026-12-07, "standardised components" in rowboat): app
// code takes its UI from components/kit, our own names for what the app
// uses, and never from what sits underneath it: shadcn's components/ui, or
// the libraries those are built on. So an implementation can change in one
// place. DESIGN_LANGUAGE.md, "The kit".

const SRC = __dirname
const UNDERNEATH = ['components/ui/', 'components/kit/']
const FORBIDDEN: Array<{ name: string, pattern: RegExp }> = [
    { name: 'shadcn component (import it from @/components/kit/…)', pattern: /(['"])(?:@\/components\/ui|(?:\.\.?\/)+(?:components\/)?ui)\/[\w-]+\1/g },
    { name: 'UI library (import it from @/components/kit/…)', pattern: /from\s+(['"])(?:@radix-ui\/[\w-]+|radix-ui|cmdk|sonner|vaul)\1/g },
]

// The attributes of the JSX tag opening at `start`, up to its closing `>`:
// braces nest to any depth, and strings, template literals and comments are skipped.
function tagAttrs(text: string, start: number): string {
    let depth = 0
    for (let i = start + 1; i < text.length; i++) {
        const c = text[i]
        if (depth > 0 && c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
            const close = text[i + 1] === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 1
            if (close <= 0) break
            i = close
        } else if ((c === '"' || c === "'" || c === '`') && opensString(text, i)) {
            const close = text.indexOf(c, i + 1)
            if (close < 0) break
            i = close
        } else if (c === '{') depth++
        else if (c === '}') depth--
        else if (c === '>' && depth === 0 && text[i - 1] !== '=') return text.slice(start, i)
    }
    return text.slice(start)
}

// A quote opens a string unless it follows a letter or a digit: that is an
// apostrophe in JSX text ("don't"), which would otherwise throw the brace count.
function opensString(text: string, i: number): boolean {
    return !/[A-Za-z0-9]/.test(text[i - 1] ?? '')
}

// A tag's own className, not one inside a JSX prop (the icon in an `action={<Button>…}`):
// the first className= at brace depth 0, with its quotes or braces.
function ownClassName(attrs: string): string {
    let depth = 0
    for (let i = 0; i < attrs.length; i++) {
        const c = attrs[i]
        if ((c === '"' || c === "'" || c === '`') && opensString(attrs, i)) {
            const close = attrs.indexOf(c, i + 1)
            if (close < 0) break
            i = close
        } else if (c === '{') depth++
        else if (c === '}') depth--
        else if (depth === 0 && attrs.startsWith('className=', i) && /\s/.test(attrs[i - 1] ?? '')) {
            const start = i + 'className='.length
            if (attrs[start] === '"') return attrs.slice(start, attrs.indexOf('"', start + 1) + 1)
            let d = 0
            for (let j = start; j < attrs.length; j++) {
                const ch = attrs[j]
                if ((ch === '"' || ch === "'" || ch === '`') && d > 0 && opensString(attrs, j)) {
                    const close = attrs.indexOf(ch, j + 1)
                    if (close < 0) return ''
                    j = close
                } else if (ch === '{') d++
                else if (ch === '}' && --d === 0) return attrs.slice(start, j + 1)
            }
            return ''
        }
    }
    return ''
}

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) return sources(path)
        return /\.tsx?$/.test(name) ? [path] : []
    })
}

describe('the kit', () => {
    it('is where app code takes its UI from', () => {
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => readFileSync(join(SRC, file), 'utf8').split('\n').flatMap((line, i) =>
                FORBIDDEN.flatMap((rule) => [...line.matchAll(rule.pattern)].map((m) => `${file}:${i + 1}  ${rule.name}: ${m[0]}`))))
        expect(found, found.join('\n')).toEqual([])
    })

    // One piece, one component (2026-12-08, "standardised components" in
    // rowboat): a search box or a segmented control built by hand is how the
    // app came to have nine of one and four styles of the other.
    it('has the one search field and the one segmented control', () => {
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const line = (index: number) => text.slice(0, index).split('\n').length
                const search = [...text.matchAll(/placeholder=\{?\s*['"`](?:Search|Find)/g)]
                    .filter((m) => /^(?:input|Input)$/.test([...text.slice(0, m.index).matchAll(/<([A-Za-z][\w.]*)/g)].pop()?.[1] ?? ''))
                    .map((m) => `${file}:${line(m.index!)}  a search field built by hand (use SearchField from @/components/kit/search-field)`)
                const segmented = [...text.matchAll(/rounded-(?:md|lg) bg-muted p-0\.5/g)]
                    .map((m) => `${file}:${line(m.index!)}  a segmented track built by hand (use Segmented from @/components/kit/segmented)`)
                return [...search, ...segmented]
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // One button family (2026-12-08, "standardise button look and feel" in
    // rowboat): a button takes its look from its variant and size, and
    // className carries layout only. Pressable is the exception, and each one
    // says why in a comment just above it.
    it('draws every button from the kit, and lets className carry layout only', () => {
        const LOOK = /^(?:bg-|rounded|border|shadow|ring|outline-(?!none)|h-|size-|p[xytrbl]?-|font-|text-(?:\[|2xs|xs|sm|base|lg|xl|[2-9]xl|foreground|muted|ink|primary|secondary|destructive|success|warning|link|on-color|accent|white|black)|hover:|focus)/
        const ROW_LAYOUT = /^(?:h-|p[xytrbl]?-|font-|text-(?:2xs|xs|sm|base|lg|xl|foreground|muted-foreground|ink-secondary))/
        const TEXT_INLINE = /^(?:font-|text-(?:2xs|xs|sm|base|lg|xl))/
        const utility = (cls: string) => cls.replace(/^(?:[\w-]+(?:-\[[^\]]*\])?:)*/, (prefixes) => /(?:^|:)hover:/.test(prefixes) ? 'hover:' : '')
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const out: string[] = []
                for (const m of text.matchAll(/<button[\s>]/g)) out.push(`${file}:${at(m.index!)}  a raw <button> (use Button, IconButton, TextButton, RowButton or Pressable from @/components/kit/button)`)
                for (const m of text.matchAll(/<(Button|IconButton|TextButton|RowButton|Pressable)\b/g)) {
                    const kind = m[1]!
                    const attrs = tagAttrs(text, m.index!)
                    const line = at(m.index!)
                    if (kind === 'Pressable') {
                        if (!lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))) out.push(`${file}:${line}  a Pressable without an "Exception: why" comment just above it`)
                        continue
                    }
                    const cls = ownClassName(attrs!)
                    const literals = [...cls.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((l) => l[2]!).join(' ')
                    for (const c of literals.split(/\s+/).filter(Boolean)) {
                        const u = utility(c)
                        if (kind === 'RowButton' && ROW_LAYOUT.test(u)) continue
                        if (kind === 'TextButton' && TEXT_INLINE.test(u)) continue
                        if (LOOK.test(u)) out.push(`${file}:${line}  ${kind} restyled through className: ${c} (choose a variant or size)`)
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // One field family (2026-12-08, "standardised components" in rowboat):
    // every place you type or pick is a kit field, which takes its look from
    // its variant and size. A file picker stays a hidden native input; any
    // other native input says why in an "Exception" comment just above it.
    it('draws every field from the kit, and lets className carry layout only', () => {
        const LOOK = /^(?:bg-|rounded|border|shadow|ring|outline-(?!none)|h-|min-h-|max-h-|size-|p[xytrbl]?-|font-(?!mono)|text-(?:\[|2xs|xs|sm|base|lg|xl|[2-9]xl|foreground|muted|ink|primary|secondary|destructive|success|warning|link|on-color|accent|white|black)|hover:|focus|placeholder:|accent-)/
        const TEXT = /^(?:font-|text-(?:2xs|xs|sm|base|lg|xl|[2-9]xl|foreground|muted-foreground|ink-secondary))/
        const HEIGHT = /^(?:h-|min-h-|max-h-)/
        const utility = (cls: string) => cls.replace(/^(?:[\w-]+(?:-\[[^\]]*\])?:)*/, (prefixes) => /(?:^|:)hover:/.test(prefixes) ? 'hover:' : /(?:^|:)focus[\w-]*:/.test(prefixes) ? 'focus:' : '')
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const out: string[] = []
                for (const m of text.matchAll(/<(input|textarea|select)\b/g)) {
                    const line = at(m.index!)
                    if (m[1] === 'input' && /\btype=["{']*(?:file|hidden)\b/.test(tagAttrs(text, m.index!))) continue
                    if (lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))) continue
                    out.push(`${file}:${line}  a native <${m[1]}> (use Input, Textarea, NativeSelect, Checkbox, Radio or Slider from @/components/kit/input)`)
                }
                // Only the kit's own fields: lucide has a Radio icon, too.
                const fromKit = new Set([...text.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"]@\/components\/kit\/[\w-]+['"]/g)]
                    .flatMap((i) => i[1]!.split(',').map((n) => n.trim().split(/\s+as\s+/).pop()!)))
                for (const m of text.matchAll(/<(Input|Textarea|NativeSelect|SelectTrigger|Checkbox|Radio|Slider)\b/g)) {
                    const kind = m[1]!
                    if (!fromKit.has(kind)) continue
                    const attrs = tagAttrs(text, m.index!)
                    const line = at(m.index!)
                    const textFree = /\bvariant=["{']*(?:inline|bare)\b/.test(attrs!)
                    const cls = ownClassName(attrs!)
                    const literals = [...cls.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((l) => l[2]!).join(' ')
                    for (const c of literals.split(/\s+/).filter(Boolean)) {
                        const u = utility(c)
                        if (kind === 'Textarea' && HEIGHT.test(u)) continue
                        if (textFree && TEXT.test(u)) continue
                        if (LOOK.test(u)) out.push(`${file}:${line}  ${kind} restyled through className: ${c} (choose a variant or size)`)
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // One badge, one count, one card (2026-12-08, "standardised components" in
    // rowboat): a label, a number or a framed group takes its look from the
    // kit's Badge, Count or Card, and an icon is sized with size-*. One built
    // by hand that has to stay says why in an "Exception" comment above it.
    it('draws badges, counts and cards from the kit, and sizes icons with size-*', () => {
        const LOOK = /^(?:bg-|rounded|border|shadow|ring|outline-(?!none)|h-|min-h-|size-|min-w-|p[xytrbl]?-|font-|text-(?:\[|2xs|xs|sm|base|lg|xl|foreground|muted|ink|primary|secondary|destructive|success|warning|link|on-color|accent|white|black|background))/
        const CARD_LOOK = /^(?:bg-|rounded|border|shadow|ring|outline-(?!none))/
        const PADDING = /^p[xytrbl]?-/
        const utility = (cls: string) => cls.replace(/^(?:[\w-]+(?:-\[[^\]]*\])?:)*/, '')
        const classes = (attrs: string) => {
            const cls = ownClassName(attrs)
            return [...cls.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].flatMap((l) => l[2]!.split(/\s+/)).filter(Boolean).map(utility)
        }
        const has = (list: string[], re: RegExp) => list.some((c) => re.test(c))
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))
                const out: string[] = []
                const fromKit = new Set([...text.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"]@\/components\/kit\/[\w-]+['"]/g)]
                    .flatMap((i) => i[1]!.split(',').map((n) => n.trim().split(/\s+as\s+/).pop()!)))
                const icons = new Set([...text.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"]lucide-react['"]/g)]
                    .flatMap((i) => i[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!)))
                for (const m of text.matchAll(/<([a-z][\w]*|[A-Z][\w]*)\b/g)) {
                    const tag = m[1]!
                    const line = at(m.index!)
                    const list = classes(tagAttrs(text, m.index!))
                    if (icons.has(tag)) {
                        const hw = list.map((c) => /^h-([\d.]+)$/.exec(c)?.[1]).find((n) => n && list.includes(`w-${n}`))
                        if (hw) out.push(`${file}:${line}  ${tag} sized h-${hw} w-${hw} (use size-${hw})`)
                        continue
                    }
                    if ((tag === 'Badge' || tag === 'Count' || tag === 'Card') && fromKit.has(tag)) {
                        const attrs = tagAttrs(text, m.index!)
                        const padFree = tag === 'Card' && /\bsize=["{']*none\b/.test(attrs)
                        for (const c of list) {
                            if (tag === 'Card' ? (CARD_LOOK.test(c) || (!padFree && PADDING.test(c))) : LOOK.test(c)) out.push(`${file}:${line}  ${tag} restyled through className: ${c} (choose a variant, size or tone)`)
                        }
                        continue
                    }
                    if (!/^[a-z]/.test(tag) || excused(line)) continue
                    const badge = has(list, /^rounded-(?:full|2xs|xs|sm|md)$/) && has(list, /^text-(?:2xs|xs)$/) && has(list, /^(?:bg-|border$)/) && has(list, /^(?:p[xy]?-|size-|min-w-)/)
                    const card = has(list, /^rounded-(?:md|lg|xl|2xl)$/) && ((list.includes('border') && !list.includes('border-0') && !list.includes('border-none') && has(list, /^p[xy]?-[\d.]+$/)) || (has(list, /^shadow-(?:md|lg|xl|2xl)$/) && has(list, /^bg-(?:popover|background|raised|card)/)))
                    if (badge) out.push(`${file}:${line}  a badge built by hand (use Badge or Count from @/components/kit/badge)`)
                    else if (card) out.push(`${file}:${line}  a card built by hand (use Card from @/components/kit/card)`)
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // How a page is put together (2026-12-08, "standardised components" in
    // rowboat): a heading is the kit's PageHeader or SectionTitle, work in
    // progress the kit's Spinner, and a button's hint its tooltip, never the
    // browser's title. A heading that is the content (a huddle's title, a
    // document's own headings) says why in an "Exception" comment above it.
    it('builds pages from the kit: headings, spinners and hints', () => {
        const LOOK = /^(?:bg-|rounded|border|shadow|ring|h-|size-|p[xytrbl]?-|font-|text-(?:\[|2xs|xs|sm|base|lg|xl|[2-9]xl|foreground|muted|ink|primary|secondary|destructive|success|warning|link|on-color|accent)|tracking-|leading-)/
        const SPINNER_LOOK = /^(?:size-|h-|w-|animate-)/
        const utility = (cls: string) => cls.replace(/^(?:[\w-]+(?:-\[[^\]]*\])?:)*/, '')
        const classes = (attrs: string) => {
            const cls = ownClassName(attrs)
            return [...cls.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].flatMap((l) => l[2]!.split(/\s+/)).filter(Boolean).map(utility)
        }
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))
                const out: string[] = []
                const fromKit = new Set([...text.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"]@\/components\/kit\/[\w-]+['"]/g)]
                    .flatMap((i) => i[1]!.split(',').map((n) => n.trim().split(/\s+as\s+/).pop()!)))
                const icons = new Set([...text.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"]lucide-react['"]/g)]
                    .flatMap((i) => i[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!)))
                for (const m of text.matchAll(/<(h[1-6]|[A-Z]\w*)\b/g)) {
                    const tag = m[1]!
                    const line = at(m.index!)
                    const attrs = tagAttrs(text, m.index!)
                    if (/^h[1-6]$/.test(tag)) {
                        if (!excused(line)) out.push(`${file}:${line}  a <${tag}> written by hand (use PageHeader or SectionTitle from @/components/kit/page)`)
                    } else if (icons.has(tag) && /^Loader/.test(tag) && classes(attrs).includes('animate-spin')) {
                        out.push(`${file}:${line}  a spinning ${tag} (use Spinner from @/components/kit/page)`)
                    } else if (fromKit.has(tag) && /^(?:Button|IconButton|TextButton)$/.test(tag) && /(?:^|\s)title=/.test(attrs)) {
                        out.push(`${file}:${line}  ${tag} with a native title (use its tooltip prop)`)
                    } else if (fromKit.has(tag) && /^(?:PageHeader|SectionTitle|EmptyState|Spinner)$/.test(tag)) {
                        for (const c of classes(attrs)) {
                            if (tag === 'Spinner' ? SPINNER_LOOK.test(c) : LOOK.test(c)) out.push(`${file}:${line}  ${tag} restyled through className: ${c} (choose a size or variant)`)
                        }
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Loading, failure and nothing-here from the kit (2026-12-10, "pages look the
    // same" in rowboat, part 3): a page said "Loading…" in a dozen ways (a spinner
    // of five sizes, centred or not, with words or without, "..." or "…"), and an
    // error as an empty state, a grey line or an icon in a circle. A page's or a
    // pane's state is LoadingState, ErrorState or EmptyState; one that has to
    // differ (a veil over a sheet that recomputes) says why in an "Exception".
    it('says loading, failed and nothing here from the kit', () => {
        const LOOK = /^(?:bg-|rounded|border|shadow|ring|p[xytrbl]?-|font-|text-|tracking-|leading-)/
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))
                const out: string[] = []
                for (const m of text.matchAll(/Loading\.\.\./g)) out.push(`${file}:${at(m.index!)}  "Loading..." (an ellipsis is one character: Loading…)`)
                for (const m of text.matchAll(/<Spinner\b[^>]*\/>\s*(?:<[a-z]+[^>]*>\s*)?(?:Loading|Opening|Rendering)/g)) {
                    if (!excused(at(m.index!))) out.push(`${file}:${at(m.index!)}  a spinner and its words built by hand (use LoadingState)`)
                }
                for (const m of text.matchAll(/<(div|p|span)\b[^>]*>\s*Loading…\s*<\/\1>/g)) {
                    if (!excused(at(m.index!))) out.push(`${file}:${at(m.index!)}  a "Loading…" line built by hand (use LoadingState)`)
                }
                for (const m of text.matchAll(/<Spinner\b[^>]*\bsize="(?:lg|xl|2xl)"/g)) {
                    if (!excused(at(m.index!))) out.push(`${file}:${at(m.index!)}  a large spinner (use LoadingState, which sizes it)`)
                }
                for (const m of text.matchAll(/<(LoadingState|ErrorState|EmptyState)\b/g)) {
                    const cls = ownClassName(tagAttrs(text, m.index!)).split(/[\s'"`]+/).map((c) => c.replace(/^(?:[\w-]+(?:-\[[^\]]*\])?:)*/, ''))
                    for (const c of cls) if (LOOK.test(c)) out.push(`${file}:${at(m.index!)}  ${m[1]} restyled through className: ${c} (choose an align or a size)`)
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Failures that say so (2026-12-11, "behaviour" in rowboat, part 2): saving a
    // note, sending, renaming or deleting a chat caught its failure, logged it and
    // said nothing, so it looked done. A catch around a call that changes something
    // says what failed (sayFailed or failed from @/lib/say-failed, a toast, an error
    // the screen shows) or rethrows; one left quiet on purpose says why in a "Best
    // effort" or "Quiet:" comment inside it.
    it('says when a change fails', () => {
        const CALL = /(?:ipc\.invoke|invokeSpace|invoke)\(\s*['"`]([\w-]+):(\w+)/g
        const SAYS = /toast|sayFailed|\bfailed\(|\bfail\(|set\w*Error\(|\berror:|kind: ['"]error|throw\b|reject\(|alert\(|[Bb]est.effort|Quiet:|Exception/
        // The end of a balanced span opened at text[open] ('{' or '(').
        const close = (text: string, open: number) => {
            let depth = 0
            for (let j = open; j < text.length; j++) {
                const c = text[j]
                if (c === '{' || c === '(' || c === '[') depth++
                else if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) return j }
            }
            return text.length
        }
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !UNDERNEATH.some((dir) => f.startsWith(dir)) && !f.startsWith('test/'))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const writes = (code: string) => [...code.matchAll(CALL)].some((m) => WRITE_VERB.test(m[2]!))
                const out: string[] = []
                for (const m of text.matchAll(/\btry\s*\{/g)) {
                    const end = close(text, m.index! + m[0].length - 1)
                    const c = /^\s*catch\s*(\([^)]*\))?\s*\{/.exec(text.slice(end + 1))
                    if (!c) continue
                    const open = end + 1 + c[0].length - 1
                    const body = text.slice(open, close(text, open))
                    if (writes(text.slice(m.index!, end)) && !SAYS.test(body)) out.push(`${file}:${at(m.index!)}  a change whose failure says nothing (sayFailed from @/lib/say-failed, or a "Best effort" comment saying why)`)
                }
                for (const m of text.matchAll(/\.catch\(/g)) {
                    const end = close(text, m.index! + m[0].length - 1)
                    const body = text.slice(m.index!, end)
                    if (writes(text.slice(Math.max(0, m.index! - 400), m.index!)) && !SAYS.test(body)) out.push(`${file}:${at(m.index!)}  a change whose failure says nothing (.catch(failed(…)), or a "Best effort" comment saying why)`)
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // One confirm (2026-12-10, "behaviour" in rowboat, part 1): the app asked "are
    // you sure?" five ways, 13 of them the operating system's window.confirm. A
    // question before an action is the kit's ConfirmDialog, or useConfirm() for
    // code that asks as it goes.
    it('asks before acting with the kit\'s confirm', () => {
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const at = (index: number) => text.slice(0, index).split('\n').length
                // A file that binds its own confirm (useConfirm's), or takes one as a parameter typed
                // with the kit's ConfirmOptions (a shared hook, 2026-12-12), may call it.
                const local = /\bconfirm\b[^\n]*=\s*useConfirm\(|const confirm\b|function confirm\b|\bconfirm:\s*\(options:\s*ConfirmOptions\)/.test(text)
                return [...text.matchAll(/(?<![\w.])(?:window\.|globalThis\.)?confirm\(/g)]
                    .filter((m) => m[0].includes('.') || !local)
                    .map((m) => `${file}:${at(m.index!)}  the browser's confirm (use ConfirmDialog, or useConfirm from @/components/kit/use-confirm)`)
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Overlays from the kit (2026-12-08, "standardised components" in rowboat):
    // a dialog is the kit's Dialog (Escape, focus kept inside, a dialog to a
    // screen reader), and a menu or a picker the kit's DropdownMenu or Command
    // (the arrow keys). One built by hand that has to stay (a menu that must
    // not take focus from an editor, a combobox under a field) says why in an
    // "Exception" comment above it.
    it('draws dialogs, menus and pickers from the kit', () => {
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))
                const out: string[] = []
                for (const m of text.matchAll(/<([a-zA-Z]\w*)\b/g)) {
                    const line = at(m.index!)
                    const attrs = tagAttrs(text, m.index!)
                    const cls = ownClassName(attrs)
                    if (/\bfixed\b/.test(cls) && /\binset-0\b/.test(cls) && /\bbg-scrim\b/.test(cls) && !excused(line)) {
                        out.push(`${file}:${line}  a modal built by hand (use Dialog from @/components/kit/dialog)`)
                    } else if (/(?:^|\s)role=["']?(?:menu|listbox)["']/.test(attrs) && !excused(line)) {
                        out.push(`${file}:${line}  a ${/role=["']?menu/.test(attrs) ? 'menu' : 'list to pick from'} built by hand (use DropdownMenu or Command from @/components/kit)`)
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // A switch has a name (2026-12-10, "pain points" in rowboat): a screen
    // reader says "switch, on" and nothing else for one without, and 14 of the
    // app's 28 had none. Its label is aria-label, aria-labelledby, an id a
    // <label htmlFor> points at, or a <label> around it.
    it('names every switch', () => {
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                return [...text.matchAll(/<Switch\b/g)].flatMap((m) => {
                    const attrs = tagAttrs(text, m.index!)
                    if (/(?:^|\s)(?:aria-label|aria-labelledby|id)=/.test(attrs)) return []
                    const before = text.slice(Math.max(0, m.index! - 600), m.index!)
                    if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) return []
                    return [`${file}:${text.slice(0, m.index!).split('\n').length}  a Switch with no name (give it aria-label)`]
                })
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Lists of rows from the kit (2026-12-10, "pages look the same" in rowboat,
    // part 2): rows hovered in a dozen washes, a div or a span with role="button"
    // held buttons of its own out of the keyboard's reach, and table rows opened
    // on a click alone. A row is the kit's ListRow (or a RowButton), its hover the
    // theme's; one that has to differ says why in an "Exception" comment.
    it('draws lists of rows from the kit', () => {
        const LOOK = /^(?:bg-|rounded|border|shadow|ring|hover:|divide-)/
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))
                const out: string[] = []
                for (const m of text.matchAll(/(?<![\w-])hover:bg-(?:accent|muted|foreground)\/[\w.[\]]+/g)) {
                    const line = at(m.index!)
                    if (!excused(line)) out.push(`${file}:${line}  a hover wash of its own: ${m[0]} (use ListRow, RowButton, or hover:bg-accent)`)
                }
                for (const m of text.matchAll(/<(div|span|li|tr|List|ListRow|ListHeader)\b/g)) {
                    const line = at(m.index!)
                    const attrs = tagAttrs(text, m.index!)
                    if (/^(?:div|span|li|tr)$/.test(m[1]!) && /(?:^|\s)role=["']button["']/.test(attrs) && !excused(line)) {
                        out.push(`${file}:${line}  a <${m[1]}> with role="button" (use ListRowTarget, RowButton or Pressable)`)
                    } else if (m[1] === 'tr' && /(?:^|\s)onClick=/.test(attrs) && !excused(line)) {
                        out.push(`${file}:${line}  a table row opened on a click alone (put a button in it)`)
                    } else if (/^List/.test(m[1]!)) {
                        const cls = ownClassName(attrs).split(/[\s'"`]+/).map((c) => c.replace(/^(?:[\w-]+(?:-\[[^\]]*\])?:)*(?=[\w-])/, (p) => (/hover:/.test(p) ? 'hover:' : '')))
                        for (const c of cls) if (LOOK.test(c)) out.push(`${file}:${line}  ${m[1]} restyled through className: ${c} (choose a variant or a size)`)
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Row actions for keyboard and touch (2026-12-11, "behaviour" in rowboat,
    // part 3): about 50 controls hid until a mouse hovered their row, each its
    // own way; a keyboard reached some of them hidden, or not at all, and a touch
    // screen never showed them. A control shown on hover is the kit's Reveal (or
    // a ListRowActions with `reveal`), which shows it to a keyboard and a touch
    // screen too; one that has to differ says why in an "Exception" comment.
    it('shows hover controls to a keyboard and a touch screen', () => {
        const HIDES = /^(?:opacity-0|invisible|hidden)$/
        // Shown on focus alone (a field that opens under the one being typed in) reaches a keyboard and a tap already.
        const SHOWS = /^group-hover(?:\/[\w-]+)?:(?:opacity-\d+|visible|flex|inline-flex|block|grid|pointer-events-auto)$/
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line).some((l) => /Exception/.test(l))
                const out: string[] = []
                for (const m of text.matchAll(/(["'`])([^"'`\n]*group-hover[^"'`\n]*)\1/g)) {
                    const classes = m[2]!.split(/\s+/)
                    const line = at(m.index!)
                    if (classes.some((c) => HIDES.test(c)) && classes.some((c) => SHOWS.test(c)) && !excused(line)) {
                        out.push(`${file}:${line}  a control shown only on hover (wrap it in <Reveal asChild> from @/components/kit/reveal, and mark its row data-reveal-host)`)
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Pages and the bars over panes from the kit (2026-12-10, "pages look the
    // same" in rowboat): every page had its own column (1120px at 30px, 720px,
    // max-w-4xl, the pane's edge), so the title moved from page to page, and the
    // bars at the top of panes measured 42, 47, 56 and 59px. A page's title is
    // drawn by Page alone, which brings the column; a bar is a PaneHeader, at the
    // theme's height. One that has to differ says why in an "Exception" comment.
    it('puts every page in a Page and every pane bar in a PaneHeader', () => {
        const BAR_HEIGHT = /^(?:h-(?:9|10|11|12|13|14|\[var\(--rowboat-header\)\])|min-h-(?:10|11|12|13|14))$/
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 4), line - 1).some((l) => /Exception/.test(l))
                const out: string[] = []
                for (const m of text.matchAll(/<(PageHeader|div|header)\b/g)) {
                    const line = at(m.index!)
                    if (excused(line)) continue
                    if (m[1] === 'PageHeader') {
                        out.push(`${file}:${line}  a page title outside a Page (use Page from @/components/kit/page)`)
                        continue
                    }
                    const tokens = ownClassName(tagAttrs(text, m.index!)).split(/[\s'"`]+/)
                    if (tokens.includes('border-b') && tokens.some((t) => BAR_HEIGHT.test(t))) {
                        out.push(`${file}:${line}  a bar sized by hand (use PaneHeader from @/components/kit/page)`)
                    }
                }
                for (const m of text.matchAll(/(?<![\w-])(rowboat-header|spaces-pane-header)(?![\w-])/g)) {
                    out.push(`${file}:${at(m.index!)}  the ${m[1]} class (use PaneHeader from @/components/kit/page)`)
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // Controls, drawn one way (2026-12-12, "controls" in rowboat): tabs were drawn
    // five ways, a dialog's width about twenty, Cancel as a ghost in half the
    // dialogs, settings rows three ways, keycaps five, and the app's shortcuts were
    // bound by hand in each place with their own rules. Each is the kit's now; one
    // that has to differ says why in an "Exception" comment.
    it('draws tabs, dialogs, settings rows and keycaps from the kit', () => {
        const WIDTH = /(?:^|\s)(?:(?:sm|md|lg):)?(?:max-w-\S+|w-\[[^\]]+\]|w-\d+vw)(?=$|\s)/
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !UNDERNEATH.some((dir) => f.startsWith(dir)))
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const at = (index: number) => text.slice(0, index).split('\n').length
                const excused = (line: number) => lines.slice(Math.max(0, line - 5), line).some((l) => /Exception/.test(l))
                const out: string[] = []
                for (const m of text.matchAll(/role=["'](tablist|tab|tabpanel)["']/g)) {
                    const line = at(m.index!)
                    if (!excused(line)) out.push(`${file}:${line}  a role="${m[1]}" by hand (use Tabs from @/components/kit/tabs)`)
                }
                for (const m of text.matchAll(/<(DialogContent|Button|Card|kbd)\b/g)) {
                    const line = at(m.index!)
                    const attrs = tagAttrs(text, m.index!)
                    if (m[1] === 'DialogContent') {
                        const cls = ownClassName(attrs)
                        if (WIDTH.test(cls) && !excused(line)) out.push(`${file}:${line}  a dialog sized through className (choose a size: sm, md, lg, xl, 2xl, 3xl, wide, screen)`)
                    } else if (m[1] === 'Button') {
                        const end = m.index! + attrs.length
                        const inner = text.slice(end, text.indexOf('</Button>', end)).replace(/\s+/g, ' ').trim()
                        if (/^>\s*Cancel$/.test(inner) && !/variant=["']outline["']/.test(attrs) && !excused(line)) out.push(`${file}:${line}  a Cancel that is not variant="outline"`)
                    } else if (m[1] === 'Card' && /(?:^|\/)settings(?:-dialog)?(?:\/|\.tsx)/.test(file)) {
                        const close = text.indexOf('</Card>', m.index!)
                        const body = text.slice(m.index!, close)
                        if (close > 0 && /<Switch\b/.test(body) && !/<Card\b/.test(body.slice(4)) && !excused(line)) out.push(`${file}:${line}  a setting drawn on a Card by hand (use SettingsRow from @/components/kit/settings)`)
                    } else if (m[1] === 'kbd' && file !== 'components/keys.tsx' && !excused(line)) {
                        out.push(`${file}:${line}  a keycap drawn by hand (use Keys from @/components/keys)`)
                    }
                }
                return out
            })
        expect(found, found.join('\n')).toEqual([])
    })

    // The app's shortcuts (2026-12-12, "controls" in rowboat): one registry,
    // @x/shared's shortcuts, which the menu bar's accelerators and the renderer's
    // bindings both read. A chord on the whole window is bound with useShortcut; one
    // that belongs to one open thing (a spreadsheet's ⌘F) says so in an Exception.
    it('binds the app\'s shortcuts from the one registry', () => {
        const CHORD = /\(\s*e\.(?:ctrlKey|metaKey)\s*\|\|\s*e\.(?:ctrlKey|metaKey)\s*\)\s*&&|if\s*\(\s*!\s*\(\s*e\.(?:metaKey|ctrlKey)\s*\|\|\s*e\.(?:metaKey|ctrlKey)\s*\)|\(\s*!e\.metaKey\s*&&\s*!e\.ctrlKey\s*\)\s*\|\||const mod = e\.metaKey \|\| e\.ctrlKey/
        const found = sources(SRC)
            .map((p) => relative(SRC, p))
            .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !UNDERNEATH.some((dir) => f.startsWith(dir)) && f !== 'hooks/use-shortcut.ts')
            .flatMap((file) => {
                const text = readFileSync(join(SRC, file), 'utf8')
                const lines = text.split('\n')
                const out: string[] = []
                lines.forEach((line, i) => {
                    if (!/(?:document|window)\.addEventListener\(\s*['"]keydown['"]/.test(line)) return
                    const handler = lines.slice(Math.max(0, i - 60), i).join('\n')
                    const start = Math.max(0, handler.lastIndexOf('useEffect('))
                    const effect = handler.slice(start)
                    // The Exception sits on the comment just above the effect.
                    if (CHORD.test(effect) && !/Exception/.test(handler.slice(Math.max(0, start - 300), start))) {
                        out.push(`${file}:${i + 1}  a window shortcut bound by hand (add it to @x/shared's shortcuts and use useShortcut)`)
                    }
                })
                return out
            })
        const menu = readFileSync(join(SRC, '../../main/src/menu.ts'), 'utf8')
        for (const m of menu.matchAll(/accelerator:\s*(?:isMac \? )?["'][^"']+["']/g)) found.push(`main/src/menu.ts  an accelerator written by hand: ${m[0]} (use the shortcuts registry)`)
        expect(found, found.join('\n')).toEqual([])
    })

    it('exports only what the app imports from it', () => {
        const app = sources(SRC).map((p) => relative(SRC, p)).filter((f) => !f.startsWith('components/kit/') && !f.startsWith('components/ui/'))
        const used = new Set<string>()
        for (const file of app) {
            const text = readFileSync(join(SRC, file), 'utf8')
            for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]@\/components\/kit\/[\w-]+['"]/g)) {
                for (const name of m[1]!.split(',')) {
                    const clean = name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim()
                    if (clean) used.add(clean)
                }
            }
        }
        const unused = sources(join(SRC, 'components/kit')).flatMap((path) => {
            const text = readFileSync(path, 'utf8')
            const names = [
                ...[...text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)].flatMap((m) => m[1]!.split(','))
                    .map((n) => n.trim().split(/\s+as\s+/).pop()!.trim()),
                // A component the kit implements itself.
                ...[...text.matchAll(/export\s+function\s+(\w+)/g)].map((m) => m[1]!),
            ].filter(Boolean)
            return names.filter((n) => !used.has(n)).map((n) => `${relative(SRC, path)}: ${n}`)
        })
        expect(unused, `Nothing imports these; drop them from the kit:\n${unused.join('\n')}`).toEqual([])
    })
})
