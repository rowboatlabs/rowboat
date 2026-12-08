import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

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
