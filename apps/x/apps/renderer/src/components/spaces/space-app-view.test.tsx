import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { FileColumn } from './files-tab'

vi.mock('@/components/markdown-editor', () => ({ MarkdownEditor: () => null }))
vi.mock('./document-viewer', () => ({ SpaceDocumentViewer: () => <div>json viewer</div> }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('react-tweet', () => ({ Tweet: () => null }))
vi.mock('@/contexts/theme-context', () => ({ useTheme: () => ({ resolvedTheme: 'dark' }) }))

// An app's manifest opens as the app (harbor spec §5 Space apps, 2026-12-15):
// a sandboxed frame at the address Harbor answers, with the bridge behind it.

const org = { id: 'org', address: 'spaces.example.com', memberId: 'arjun' } as OrgWithSpaces
const space = { id: 'space', name: 'rowboat' } as spaces.Space
const entry = (id: string, path: string, version = 1) => ({ id, path, version, updatedAt: '2026-12-15T10:00:00.000Z' }) as spaces.SpacesAssetEntry
const entries = [entry('m', 'apps/activity/rowboat-app.json'), entry('p', 'apps/activity/dist/index.html'), entry('d', 'apps/activity/data/activity.json', 4)]
const manifest = { schemaVersion: 1, name: 'activity', title: 'GitHub activity', description: '', entry: 'index.html' }
const invoke = vi.fn()
let opens = 0

beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    opens = 0
    invoke.mockImplementation(async (channel, args) => {
        if (channel === 'spaces:readAsset' && args.assetId === 'm') return { id: 'm', path: 'apps/activity/rowboat-app.json', version: 1, content: JSON.stringify(manifest), recentHistory: [] }
        if (channel === 'spaces:readAsset' && args.assetId === 'd') return { id: 'd', path: 'apps/activity/data/activity.json', version: 4, content: '{"merged":3}', recentHistory: [] }
        if (channel === 'spaces:openAppFrame') return { url: `https://org.example/v1/app-frames/token${++opens}/index.html`, expiresAt: '2026-12-15T11:00:00.000Z', manifest }
        if (channel === 'spaces:listMembers') return { members: [] }
        throw new Error(`Unexpected channel ${channel}`)
    })
    window.ipc = { ...window.ipc, invoke } as typeof window.ipc
})
afterEach(cleanup)

const column = (list = entries) => (
    <FileColumn org={org} space={space} assetId="m" entries={list} memberNames={new Map([['arjun', 'Arjun']])} refreshTick={0} onChanged={vi.fn()} />
)

const frame = async () => await screen.findByTitle('GitHub activity') as HTMLIFrameElement

/** A message as the frame would send it; the answer is what the frame's window is posted. */
async function ask(el: HTMLIFrameElement, data: unknown, source: Window | null = el.contentWindow) {
    const posted = vi.spyOn(el.contentWindow!, 'postMessage').mockImplementation(() => {})
    await act(async () => { window.dispatchEvent(new MessageEvent('message', { data, source })) })
    return posted
}

describe('a space app', () => {
    it('opens in a frame with scripts and no origin, at the address Harbor answered', async () => {
        render(column())
        const el = await frame()
        expect(el.getAttribute('src')).toBe('https://org.example/v1/app-frames/token1/index.html')
        expect(el.getAttribute('sandbox')).toBe('allow-scripts')
        expect(invoke).toHaveBeenCalledWith('spaces:openAppFrame', { orgId: 'org', spaceId: 'space', folder: 'activity' })
        expect(screen.queryByText('json viewer')).not.toBeInTheDocument()
    })

    it("answers its frame's requests as the member looking", async () => {
        render(column())
        const el = await frame()
        const posted = await ask(el, { rowboat: 1, id: 1, method: 'me' })
        await waitFor(() => expect(posted).toHaveBeenCalledWith({ rowboat: 1, id: 1, ok: true, result: { id: 'arjun', name: 'Arjun' } }, '*'))
        const read = await ask(el, { rowboat: 1, id: 2, method: 'data.read', params: { path: 'activity.json' } })
        await waitFor(() => expect(read).toHaveBeenCalledWith(expect.objectContaining({ id: 2, ok: true, result: expect.objectContaining({ content: '{"merged":3}' }) }), '*'))
    })

    it('answers no other window', async () => {
        render(column())
        const el = await frame()
        const posted = await ask(el, { rowboat: 1, id: 1, method: 'me' }, window)
        await new Promise((r) => setTimeout(r, 0))
        expect(posted).not.toHaveBeenCalled()
    })

    it('tells the frame when its data changes', async () => {
        const view = render(column())
        const el = await frame()
        const posted = vi.spyOn(el.contentWindow!, 'postMessage').mockImplementation(() => {})
        view.rerender(column(entries.map((e) => e.id === 'd' ? { ...e, version: 5 } : e)))
        await waitFor(() => expect(posted).toHaveBeenCalledWith({ rowboat: 1, event: 'data.changed', path: 'activity.json' }, '*'))
        expect(opens).toBe(1)
    })

    it('opens again when its pages change', async () => {
        const view = render(column())
        await frame()
        view.rerender(column(entries.map((e) => e.id === 'p' ? { ...e, version: 2 } : e)))
        await waitFor(async () => expect((await frame()).getAttribute('src')).toContain('token2'))
    })

    it('says why when it cannot open', async () => {
        invoke.mockImplementation(async (channel) => {
            if (channel === 'spaces:readAsset') return { id: 'm', path: 'apps/activity/rowboat-app.json', version: 1, content: '{}', recentHistory: [] }
            if (channel === 'spaces:openAppFrame') throw new Error("the app's page is missing: apps/activity/dist/index.html")
            if (channel === 'spaces:listMembers') return { members: [] }
            throw new Error(`Unexpected channel ${channel}`)
        })
        render(column())
        expect(await screen.findByText('Could not open the app')).toBeInTheDocument()
        expect(screen.getByText("the app's page is missing: apps/activity/dist/index.html")).toBeInTheDocument()
    })
})
