import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/mermaid-renderer', () => ({ MermaidRenderer: () => null }))

import { SpacePre } from './space-mermaid'

// Streamdown's code block draws its own <pre> (2026-12-15, spaces-ux plans/code-block-copy.md).
afterEach(cleanup)

describe('SpacePre', () => {
    it('passes a fence through without wrapping it in a second <pre>', () => {
        const { container } = render(<div><SpacePre><div data-streamdown="code-block"><pre><code>x</code></pre></div></SpacePre></div>)
        expect(container.querySelectorAll('pre')).toHaveLength(1)
        expect(container.querySelector('[data-streamdown="code-block"]')?.parentElement?.tagName).toBe('DIV')
    })

    it('keeps a raw <pre> of plain text a <pre>', () => {
        const { container } = render(<SpacePre>{'  indented\ntext'}</SpacePre>)
        expect(container.querySelector('pre')?.textContent).toBe('  indented\ntext')
    })
})
