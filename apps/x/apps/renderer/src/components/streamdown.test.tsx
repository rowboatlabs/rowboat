import fs from 'node:fs'
import path from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Streamdown } from './streamdown'
import { rehypeTrimCodeBlock } from '@/lib/rehype-trim-code-block'

// Raw HTML in someone else's Markdown never becomes live markup (streamdown.tsx).

afterEach(cleanup)

const html = (markdown: string) => render(<Streamdown>{markdown}</Streamdown>).container

describe('Streamdown, sanitized', () => {
    it('drops a frame that would run script in the app', () => {
        const out = html('<iframe srcdoc="<script>parent.document.title=1</script>"></iframe> after')
        expect(out.querySelector('iframe')).toBeNull()
        expect(out.textContent).toContain('after')
    })

    it('drops scripts, styles and event handlers', () => {
        const out = html('<script>alert(1)</script><style>body{display:none}</style><img src="x.png" onerror="alert(1)"><div onclick="alert(1)">hi</div>')
        expect(out.querySelector('script')).toBeNull()
        expect(out.querySelector('style')).toBeNull()
        expect(out.querySelector('[onerror]')).toBeNull()
        expect(out.querySelector('[onclick]')).toBeNull()
        expect(out.textContent).toContain('hi')
    })

    it('keeps the HTML people use in Markdown', () => {
        const out = html('line one<br>line two\n\n<details><summary>More</summary>hidden</details>\n\nH<sub>2</sub>O')
        expect(out.querySelector('br')).not.toBeNull()
        expect(out.querySelector('details summary')?.textContent).toBe('More')
        expect(out.querySelector('sub')?.textContent).toBe('2')
    })

    // Code blocks and math load lazily (Suspense, KaTeX's CSS), which jsdom
    // cannot; they were checked in a browser.
    it('still renders Markdown', () => {
        const out = html('**bold** and a [link](https://example.com)')
        expect(out.querySelector('[data-streamdown="strong"]')?.textContent).toBe('bold')
        expect(out.querySelector('a')?.getAttribute('href')).toBe('https://example.com/')
    })
})

describe('Streamdown imports', () => {
    it('come from the sanitizing wrapper, never from streamdown itself', () => {
        const root = path.resolve(__dirname, '..')
        const offenders: string[] = []
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name)
                if (entry.isDirectory()) walk(full)
                else if (/\.tsx?$/.test(entry.name) && !full.endsWith(path.join('components', 'streamdown.tsx'))) {
                    if (/import\s*\{[^}]*\bStreamdown\b[^}]*\}\s*from\s*['"]streamdown['"]/.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(root, full))
                }
            }
        }
        walk(root)
        expect(offenders).toEqual([])
    })
})

// A fenced block's last newline (2026-12-15, spaces-ux plans/code-block-copy.md):
// it drew an empty numbered line and rode along on Copy into a terminal.
describe('rehypeTrimCodeBlock', () => {
    type Node = { type: string; tagName?: string; value?: string; children?: Node[] }
    const text = (value: string): Node => ({ type: 'text', value })
    const el = (tagName: string, children: Node[]): Node => ({ type: 'element', tagName, children })
    const trim = (tree: Node) => { rehypeTrimCodeBlock()(tree); return tree }

    it('drops the one newline after a block\'s last line', () => {
        const code = el('code', [text('rm -rf ~/.cache && pnpm install\n')])
        trim(el('root', [el('pre', [code])]))
        expect(code.children![0]!.value).toBe('rm -rf ~/.cache && pnpm install')
    })

    it('keeps a blank line the author left before the fence, and every line inside', () => {
        const code = el('code', [text('a\n\nb\n\n')])
        trim(el('pre', [code]))
        expect(code.children![0]!.value).toBe('a\n\nb\n')
    })

    it('leaves inline code, and a block with no trailing newline, as they are', () => {
        const inline = el('code', [text('pnpm dev\n')])
        const block = el('code', [text('x = 1')])
        trim(el('root', [el('p', [inline]), el('pre', [block])]))
        expect(inline.children![0]!.value).toBe('pnpm dev\n')
        expect(block.children![0]!.value).toBe('x = 1')
    })
})
