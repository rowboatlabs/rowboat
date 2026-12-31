import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// The theme guard (2026-12-07, "consistent-ui", "fonts" and "corners and
// shadows" in rowboat): every colour, font, font size, corner and shadow the
// renderer draws comes from styles/theme.css,
// so a new look is an edit to that one file. This fails on a colour, a font
// stack or a font size written anywhere else, with the file and line, so it
// is fixed by naming the role or the step (bg-muted, text-success, text-sm,
// var(--text-sm)) or, if none fits, by adding one to the theme.
// DESIGN_LANGUAGE.md, "The theme", lists them.

const SRC = __dirname
const THEME = 'styles/theme.css'

// Files that draw colours which are not the app's: someone else's brand, a
// picture, or a document the user made. Each says why. Keep it short; a file
// here because nobody moved it to the theme yet does not belong.
const EXEMPT: Record<string, string> = {
    'components/onboarding/provider-icons.tsx': "other companies' logos (Google, Microsoft, Slack, …), in their own colours",
    'components/talking-head.tsx': 'the mascot, drawn in its fixed ink and cream',
    'components/tour-vignettes.tsx': "cartoons in the mascot's fixed palette, beside a mascot that never changes",
    'components/product-tour.tsx': "the tour's sea-voyage artwork: waves, the chart, the boat",
    'components/pptx/canvas.tsx': "the user's slides, in the deck's own colours",
    'components/pptx/text-dom.ts': "the deck's own fonts",
    'lib/huddle-board.ts': "what the agent draws on the user's whiteboard, in Excalidraw's own palette and sizes",
    'components/spaces/huddle-board.tsx': "the picture of the user's whiteboard the agent is shown, on the board's white paper",
}

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const UTILITY = 'bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|caret|accent|placeholder|shadow'
const RULES: Array<{ name: string, pattern: RegExp }> = [
    { name: 'hex colour', pattern: /(?<![\w&/])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g },
    { name: 'colour function', pattern: /(?<![a-zA-Z0-9-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g },
    { name: 'Tailwind palette colour', pattern: new RegExp(`(?<![\\w-])(?:${UTILITY})-(?:(?:${PALETTE})-\\d{2,3}|black|white)(?![\\w-])`, 'g') },
    // A grey mixed from the ink reads cool beside the warm fills (how the Spaces header came to mismatch its rail).
    { name: 'fill mixed from ink (use bg-muted, bg-accent or bg-selected)', pattern: /(?<![\w-])bg-(?:foreground|primary|black)\/(?:\[0?\.(?:0\d*|1[0-2]?)\]|[1-9]|1[0-2])(?![\w.])/g },
    { name: 'named colour', pattern: /(?:color|background|fill|stroke|outline|border(?:-[a-z]+)?)\s*:\s*['"`]?(?:white|black|red|green|blue|gray|grey|silver|yellow|orange|purple|pink)\b/g },
    // A clamp() or a font: shorthand writes a size too (2026-12-11).
    { name: 'font size (name a step: text-sm, var(--text-sm))', pattern: /(?<![\w-])text-\[[0-9.]+(?:px|rem|pt)\]|font-size:\s*(?:clamp\([^;}\n]*?)?[0-9.]+(?:px|rem|pt)\b|(?<![\w-])font:[^;}\n]*?(?<![\w.-])[0-9.]+(?:px|rem|pt)\b|fontSize:\s*(?:['"`][0-9.]+(?:px|rem|pt)?['"`]|[0-9.]+)/g },
    // Tailwind draws nothing for a size name the theme doesn't define, so a typo or a retired step fails here.
    { name: 'size not on the scale', pattern: /(?<![\w-])text-(?:md|xxs|[3-9]xs|10xl)(?![\w-])/g },
    // Corners and shadows (2026-12-07, "corners and shadows" in rowboat). Plain `rounded` and `shadow` are Tailwind's own fixed values, outside the theme.
    { name: 'corner radius (name a step: rounded-md, var(--radius-md))', pattern: /(?<![\w-])rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee|x|y))?-\[[0-9.]+(?:px|rem)\]|border(?:-[a-z]+)*-radius:[^;}\n]*?(?<![\w.-])(?:[1-9]\d*(?:\.\d+)?|0?\.\d+)(?:px|rem)\b|borderRadius:\s*[1-9]\d?\b/g },
    { name: 'plain rounded or shadow (name a step: rounded-xs, shadow-sm)', pattern: /(?<=(?:className|class=|cn\(|clsx\(|@apply)[^\n]*)(?<=['"`\s])(?:rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee|x|y))?|shadow)(?=['"`\s;])/g },
    { name: 'font stack', pattern: /font-family:(?!\s*(?:inherit|var\())\s*[^;}\n]+|fontFamily:\s*['"`](?!var\()[^'"`$]+['"`]/g },
    // Grey text (2026-12-11, "theme hygiene" in rowboat): ink faded to 130 strengths
    // in markup and 48 in stylesheets, some near 2:1 against the 4.5:1 the
    // theme holds for small text. Text is one of four inks: foreground,
    // ink-secondary, muted-foreground (the faintest for words), ink-faint
    // (disabled, and glyphs that carry nothing to read).
    { name: 'faded ink (name one: text-foreground, text-ink-secondary, text-muted-foreground, text-ink-faint)', pattern: /(?<![\w-])(?:[\w&[\]_/-]+:)*text-(?:foreground|muted-foreground|sidebar-foreground|ink-[a-z]+)\/\d+(?![\w.])|(?<![\w-])(?:color|--[\w-]*(?:foreground|text|ink|fg)[\w-]*):\s*color-mix\(in \w+,\s*var\(--(?:foreground|muted-foreground|sidebar-foreground|ink-[\w-]+)\)\s*[\d.]+%/g },
]

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) return sources(path)
        return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
    })
}

/**
 * Comments say why, and may quote a value; only code is checked. Strings are
 * skipped over so a path like "dist/*.js" opens no comment, and every comment
 * character becomes a space so line numbers still match.
 */
function stripComments(text: string, css: boolean): string {
    let out = ''
    let quote = ''
    for (let i = 0; i < text.length; i++) {
        const c = text[i]!
        if (quote) {
            out += c
            if (c === '\\') { out += text[++i] ?? ''; continue }
            if (c === quote || (c === '\n' && quote !== '`')) quote = ''
            continue
        }
        if (c === '"' || c === "'" || c === '`') { quote = c; out += c; continue }
        // A regex literal may hold a quote (/["'`]/); step over it whole.
        if (!css && c === '/' && text[i + 1] !== '/' && text[i + 1] !== '*' && /[(,=:[!&|?{};]\s*$|return\s*$/.test(text.slice(Math.max(0, i - 12), i))) {
            let j = i + 1
            for (let inClass = false; j < text.length && text[j] !== '\n'; j++) {
                if (text[j] === '\\') { j++; continue }
                if (text[j] === '[') inClass = true
                else if (text[j] === ']') inClass = false
                else if (text[j] === '/' && !inClass) break
            }
            out += text.slice(i, j + 1)
            i = j
            continue
        }
        const block = text.startsWith('/*', i)
        if (!block && (css || !text.startsWith('//', i) || text[i - 1] === ':')) { out += c; continue }
        const close = block ? text.indexOf('*/', i + 2) : text.indexOf('\n', i)
        const stop = close === -1 ? text.length : close + (block ? 2 : 0)
        out += text.slice(i, stop).replace(/[^\n]/g, ' ')
        i = stop - 1
    }
    return out
}

function violations(file: string): string[] {
    const text = stripComments(readFileSync(join(SRC, file), 'utf8'), file.endsWith('.css'))
    const lines = text.split('\n')
    // A line may be excused by an "Exception (theme)" comment just above it, saying why.
    const raw = readFileSync(join(SRC, file), 'utf8').split('\n')
    const found: string[] = []
    lines.forEach((line, i) => {
        if (raw.slice(Math.max(0, i - 3), i).some((l) => /Exception \(theme\)/.test(l))) return
        for (const rule of RULES) {
            for (const match of line.matchAll(rule.pattern)) {
                found.push(`${file}:${i + 1}  ${rule.name}: ${match[0].trim().slice(0, 60)}`)
            }
        }
    })
    return found
}

describe('the theme', () => {
    const files = sources(SRC).map((p) => relative(SRC, p)).filter((f) => f !== THEME)

    it('is the only place a colour or a font stack is written', () => {
        const found = files.filter((f) => !(f in EXEMPT)).flatMap(violations)
        expect(found, `Name a role from ${THEME} instead:\n${found.join('\n')}`).toEqual([])
    })

    it('exempts only files that still exist and still need it', () => {
        const stale = Object.keys(EXEMPT).filter((f) => !files.includes(f) || violations(f).length === 0)
        expect(stale).toEqual([])
    })

    // `npx shadcn add` writes a component's colours into the palette blocks
    // (2026-12-07, "standardise setup" in rowboat). A name the shared roles
    // already map, such as --sidebar, lands there as a dead literal the roles
    // block overrides; this says to delete it.
    it('keeps each name in one place: the palette, or the shared roles', () => {
        const text = readFileSync(join(SRC, THEME), 'utf8')
        const names = (selector: string) => {
            const start = text.indexOf(`\n${selector} {\n`)
            expect(start, `${THEME} has no "${selector.replace(/\n/g, ' ')} {" block`).toBeGreaterThan(-1)
            const body = text.slice(start, text.indexOf('\n}', start))
            return new Set([...body.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]!))
        }
        const roles = names(':root,\n.dark')
        const twice = [...names(':root'), ...names('.dark')].filter((n) => roles.has(n))
        expect(twice, `Defined in a palette block and in the shared roles; delete the palette copy:\n${[...new Set(twice)].join('\n')}`).toEqual([])
    })

    // A class names something the theme builds (2026-12-10, "pain points" in
    // rowboat). Tailwind writes nothing for a colour the theme doesn't define,
    // so `text-destructive-foreground` left two red buttons with the wrong ink,
    // and `prose` did nothing, the typography plugin not being installed.
    it('names only colours and classes it builds', () => {
        const theme = readFileSync(join(SRC, THEME), 'utf8')
        const colours = new Set([...theme.matchAll(/--color-([\w-]+):/g)].map((m) => m[1]!))
        const found = files.filter((f) => f.endsWith('.tsx')).flatMap((file) =>
            readFileSync(join(SRC, file), 'utf8').split('\n').flatMap((line, i) => [
                ...[...line.matchAll(new RegExp(`(?<![\\w-])(?:[\\w-]+:)*(?:${UTILITY})-([a-z]+(?:-[a-z]+)*-foreground)(?=[\\s"'\`/]|$)`, 'g'))]
                    .filter((m) => !colours.has(m[1]!))
                    .map((m) => `${file}:${i + 1}  ${m[0]} (no --color-${m[1]} in ${THEME})`),
                ...[...line.matchAll(/(?<![\w-])(?:[\w-]+:)*(?:not-)?prose(?:-[a-z]+)?(?=[\s"'`]|$)/g)]
                    .filter(() => /className|class:|cn\(|['"`][\w\s:[\]&>*-]*$/.test(line.slice(0, line.indexOf('prose'))))
                    .map((m) => `${file}:${i + 1}  ${m[0]} (no typography plugin: prose builds nothing)`),
            ]))
        expect(found, found.join('\n')).toEqual([])
    })

    // Dead CSS (2026-12-11, "theme hygiene" in rowboat): a 473-line stylesheet
    // styled a panel that no longer existed, still imported, and a dozen rules
    // elsewhere styled classes nothing drew. A class a stylesheet styles is
    // named in the code, or is one a library adds.
    it('styles only classes something draws', () => {
        const LIBRARY = new Set([
            'is-editor-empty', 'ProseMirror-selectednode', 'tableWrapper', 'selectedCell', // tiptap and ProseMirror
            'react-tweet-theme', // react-tweet
            'theme--dark', 'default-sidebar-trigger', 'HelpDialog__header', // Excalidraw
            'task-list-item', 'katex-display', // GitHub-flavoured markdown and KaTeX, through Streamdown
        ])
        const code = files.filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(join(SRC, f), 'utf8')).join('\n')
        const found = files.filter((f) => f.endsWith('.css')).flatMap((file) => {
            const css = stripComments(readFileSync(join(SRC, file), 'utf8'), true)
            const classes = new Set([...css.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]!))
            return [...classes].filter((c) => !LIBRARY.has(c) && !code.includes(c)).map((c) => `${file}  .${c} (nothing draws it: delete the rule)`)
        })
        expect(found, found.join('\n')).toEqual([])
    })

    // Cascade layers (2026-12-11, "theme hygiene" in rowboat): 11 stylesheets sat
    // outside any layer, so every rule in them beat the className in the markup,
    // and a library's CSS beat both. Each stylesheet states the one order first and
    // puts its rules in a layer: components for ours, vendor for a library's
    // (imported with layer(vendor)), overrides only with a comment saying why.
    it('puts every stylesheet in a layer', () => {
        const ORDER = '@layer theme, base, vendor, components, utilities, overrides;'
        const found = files.flatMap((file) => {
            const raw = readFileSync(join(SRC, file), 'utf8')
            if (file.endsWith('.css')) {
                const css = stripComments(raw, true)
                const out: string[] = []
                if (!css.trimStart().startsWith(ORDER)) out.push(`${file}  does not state the layer order first (${ORDER})`)
                // What is left outside every @layer block and statement.
                let rest = '', depth = 0, inLayer = 0
                for (let i = 0; i < css.length; i++) {
                    if (depth === 0 && css.startsWith('@layer', i)) {
                        const semi = css.indexOf(';', i), brace = css.indexOf('{', i)
                        if (semi >= 0 && (brace < 0 || semi < brace)) { i = semi; continue }
                        inLayer = 1; depth = 1; i = brace; continue
                    }
                    if (css[i] === '{') depth++
                    else if (css[i] === '}') { depth--; if (depth === 0) { inLayer = 0; continue } }
                    if (!inLayer) rest += css[i]
                }
                rest = rest.replace(/@(?:import|source|charset)[^;]*;/g, (m) => {
                    if (/@import\s+['"](?!\.\/styles|\.\/)[^'"]*node_modules|@import\s+['"]@(?!\/)/.test(m) && !/layer\(vendor\)/.test(m)) out.push(`${file}  imports a library's CSS outside the vendor layer: ${m.trim()}`)
                    return ''
                })
                // A file left unlayered whole says why at its top (Excalidraw's skin).
                if (rest.trim() && !/^\s*(?:\/\*[\s\S]*?\*\/\s*)*@layer[^;]*;\s*\/\*[^*]*Exception/.test(raw)) out.push(`${file}  has rules outside a layer: ${rest.trim().slice(0, 80)}`)
                const lines = raw.split('\n')
                lines.forEach((line, i) => {
                    if (/@layer overrides\s*\{/.test(line) && !/\*\/\s*$/.test(lines[i - 1] ?? '') && !/^\s*\/\*/.test(lines[i + 1] ?? '')) out.push(`${file}:${i + 1}  an overrides block without a comment saying why`)
                })
                return out
            }
            // A library's stylesheet imported from code lands outside every layer.
            const lines = raw.split('\n')
            return lines.flatMap((line, i) => /import\(?\s*['"](?![@]\/|\.)[^'"]+\.css['"]/.test(line) && !lines.slice(Math.max(0, i - 4), i).some((l) => /Exception/.test(l))
                ? [`${file}:${i + 1}  a library's CSS imported from code, outside the layers (import it from a stylesheet with layer(vendor))`] : [])
        })
        expect(found, found.join('\n')).toEqual([])
    })

    // Spaces' message dialect (2026-12-11, "theme hygiene" in rowboat): its link blue,
    // its red and its amber had spread from messages into tasks, the calendar, the
    // chart, unread dots and the kit's own TextButton, so Spaces had two blues, two
    // reds and two ambers. The --stream-* colours are a message's own text; the rest
    // names a role (link, destructive, warning, progress).
    it('keeps the message colours to messages', () => {
        const MESSAGES = new Set([
            'components/spaces/message-row.tsx', 'components/spaces/message-link.tsx', 'components/spaces/space-markdown.tsx',
            'components/spaces/space-header-menus.tsx', // the space menu's "@you" chip, drawn as a mention of you is
            'styles/message-prose.css', 'styles/space-composer.css', 'styles/spaces.css', 'styles/spaces-header.css',
        ])
        const found = files.filter((f) => !MESSAGES.has(f)).flatMap((file) =>
            readFileSync(join(SRC, file), 'utf8').split('\n').flatMap((line, i) =>
                /var\(--stream-/.test(line) ? [`${file}:${i + 1}  a message colour outside a message: ${line.trim().slice(0, 80)}`] : []))
        expect(found, found.join('\n')).toEqual([])
    })
})
