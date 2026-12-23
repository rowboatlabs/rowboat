import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { FileColumn } from './files-tab'

const viewer = vi.fn<(props: unknown) => null>(() => null)
vi.mock('@/components/markdown-editor', () => ({ MarkdownEditor: () => null }))
vi.mock('@/components/rich-markdown-viewer', () => ({ RichMarkdownViewer: (props: unknown) => viewer(props) }))
vi.mock('./document-viewer', () => ({ SpaceDocumentViewer: () => null }))
vi.mock('@/contexts/theme-context', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))

// A code file shows as code, not through the markdown viewer (2026-12-23, Gagan in rowboat).

const org = { id: 'org', address: 'spaces.example.com' } as OrgWithSpaces
const space = { id: 'space', name: 'Team' } as spaces.Space
const invoke = vi.fn()
beforeEach(() => {
    vi.clearAllMocks()
    window.ipc = { ...window.ipc, invoke } as typeof window.ipc
})
afterEach(cleanup)

function open(path: string, content: string) {
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:readAsset') return { id: path, path, content, version: 1, recentHistory: [] }
        if (channel === 'spaces:assetHistory') return { changeSets: [] }
        throw new Error(`Unexpected channel ${channel}`)
    })
    render(<FileColumn org={org} space={space} assetId={path} memberNames={new Map()} refreshTick={0} onChanged={vi.fn()} />)
}

describe('code in Files', () => {
    it('shows a .py file as code, every line and its indentation kept', async () => {
        open('code/fib.py', 'def fib(n):\n    return n\n')
        const view = await screen.findByTestId('code-file-view')
        await waitFor(() => expect(view.textContent).toContain('def fib(n):'))
        expect(view.querySelectorAll('.cm-line')[1]?.textContent).toBe('    return n')
        expect(viewer).not.toHaveBeenCalled()
    })

    it('still renders Markdown as a page', async () => {
        open('notes.md', '# Notes')
        await waitFor(() => expect(viewer).toHaveBeenCalled())
        expect(screen.queryByTestId('code-file-view')).toBeNull()
    })
})
