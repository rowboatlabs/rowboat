import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { spaces } from '@x/shared'
import { AttachmentColumn, BlobImage, SpaceAssetsProvider, SpaceMarkdown, SpaceNavProvider, SpaceRefsProvider } from './space-markdown'
import { SpaceMembersProvider, SpaceProfilesProvider } from './member-text'
import { assetWireUrl, blobWireUrl } from '@/lib/spaces-presentation'

const refs = { orgId: 'org', spaceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', orgAddress: 'spaces.example.com' }
const OTHER_SPACE = '01ARZ3NDEKTSV4RRFFQ69G5FB0'
// The reader's own org listing — what a space chip resolves its name through.
const { listing } = vi.hoisted(() => ({
    listing: {
        id: 'org', name: 'Org', address: 'spaces.example.com', baseUrl: 'https://spaces.example.com', memberId: 'me', authKind: 'dev',
        spaces: [
            { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', name: 'General', createdAt: '', kind: 'shared' },
            { id: '01ARZ3NDEKTSV4RRFFQ69G5FB0', name: 'Design', createdAt: '', kind: 'shared' },
        ],
        directs: [{ id: '01ARZ3NDEKTSV4RRFFQ69G5FC0', name: 'direct', createdAt: '', kind: 'direct' }],
        directLabels: { '01ARZ3NDEKTSV4RRFFQ69G5FC0': 'Harsh' },
    },
}))
// pdf.js stands in for a one-page document: the thumbnail only needs a page to draw.
const pdfRender = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
const pdfGetDocument = vi.fn(() => ({ promise: Promise.resolve({
    getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 130 * scale }), render: pdfRender }),
    destroy: async () => {},
}) }))
vi.mock('@/lib/pdfjs', () => ({ loadPdfJs: async () => ({ getDocument: pdfGetDocument }) }))

vi.mock('@/hooks/use-spaces', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/hooks/use-spaces')>()),
    useSpacesOrgs: () => ({ orgs: [listing], loading: false, refresh: async () => {} }),
}))
const firstHash = 'a'.repeat(64)
const secondHash = 'b'.repeat(64)
const body = `Photos\n\n![First](${blobWireUrl(refs, firstHash, 'first.png')})\n\n![Second](${blobWireUrl(refs, secondHash, 'second.png')})\n\n![Third](https://example.com/third.png)`
const invoke = vi.fn().mockResolvedValue({ saved: true })

beforeEach(() => { Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } }); invoke.mockReset().mockResolvedValue({ saved: true }) })
afterEach(cleanup)

describe('Spaces message image carousel', () => {
    it('uses actual markdown tiles, opens the clicked image, and navigates only that message', async () => {
        const openAttachment = vi.fn()
        render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={openAttachment}>
            <SpaceMarkdown body={body} />
            <SpaceMarkdown body="![Other](https://example.com/other.png)" />
        </SpaceNavProvider></SpaceRefsProvider>)
        fireEvent.click(await screen.findByRole('button', { name: 'Preview Second' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('img', { name: 'Second' })).toBeInTheDocument()
        expect(within(dialog).getByRole('status')).toHaveTextContent('2 of 3')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:saveBlob', {
            orgId: 'org', spaceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', hash: secondHash, suggestedName: 'second.png',
        }))
        fireEvent.click(within(dialog).getByRole('img'))
        fireEvent.click(within(dialog).getByRole('button', { name: 'Next image' }))
        expect(within(dialog).getByRole('img', { name: 'Third' }).style.transform).toContain('scale(1)')
        expect(within(dialog).getByRole('button', { name: 'Next image' })).toBeDisabled()
        expect(within(dialog).getByRole('link', { name: 'Open original' })).toHaveAttribute('href', 'https://example.com/third.png')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:saveImageUrl', { url: 'https://example.com/third.png' }))
        fireEvent.keyDown(dialog, { key: 'ArrowLeft' })
        fireEvent.keyDown(dialog, { key: 'ArrowLeft' })
        expect(within(dialog).getByRole('img', { name: 'First' })).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Previous image' })).toBeDisabled()
        fireEvent.keyDown(dialog, { key: 'Escape' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        fireEvent.keyDown(screen.getByRole('button', { name: 'Preview Second' }), { key: 'Enter' })
        expect(screen.getByRole('status')).toHaveTextContent('2 of 3')
        expect(openAttachment).not.toHaveBeenCalled()
    })

    it('includes pasted image URLs, skips files and failed images, and handles one image', async () => {
        render(<SpaceMarkdown body={'![First](https://example.com/first.png)\n\nhttps://example.com/pasted.gif\n\n[Document](https://example.com/file.pdf)\n\n![Broken](https://example.com/broken.png)'} />)
        fireEvent.error(await screen.findByRole('button', { name: 'Preview Broken' }))
        fireEvent.click(screen.getByRole('button', { name: 'Preview First' }))
        expect(screen.getByRole('status')).toHaveTextContent('1 of 2')
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' })
        expect(within(screen.getByRole('dialog')).getByRole('img')).toHaveAttribute('src', 'https://example.com/pasted.gif')
        fireEvent.click(screen.getByRole('button', { name: 'Close image preview' }))
        cleanup()
        render(<SpaceMarkdown body="![Only](https://example.com/only.png)" />)
        fireEvent.click(await screen.findByRole('button', { name: 'Preview Only' }))
        expect(screen.queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument()
    })
})

describe('Message body line breaks', () => {
    it('renders a newline inside a paragraph as a break, the way both composers write one', async () => {
        const { container } = render(<SpaceMarkdown body={'line one\nline two'} />)
        await waitFor(() => expect(container.querySelector('p')).toBeInTheDocument())
        expect(container.querySelector('p br')).toBeInTheDocument()
    })

    it('still separates paragraphs on a blank line', async () => {
        const { container } = render(<SpaceMarkdown body={'first\n\nsecond'} />)
        await waitFor(() => expect(container.querySelectorAll('p')).toHaveLength(2))
        expect(container.querySelector('br')).not.toBeInTheDocument()
    })
})

describe('Image rows (2026-12-07)', () => {
    const wide = blobWireUrl(refs, firstHash, 'wide.png', { width: 2360, height: 1506 })
    const tall = blobWireUrl(refs, secondHash, 'tall.png', { width: 1256, height: 986 })

    it('puts attachments written one per line on one justified row, no breaks between them', async () => {
        const { container } = render(<SpaceRefsProvider refs={refs}><SpaceMarkdown body={`look\n\n![wide](${wide})\n![tall](${tall})`} /></SpaceRefsProvider>)
        const first = await screen.findByRole('button', { name: 'Preview wide' })
        const second = screen.getByRole('button', { name: 'Preview tall' })
        expect(first.closest('p')).toBe(second.closest('p'))
        expect(first.closest('p')!.querySelector('br')).not.toBeInTheDocument()
        // Each tile's share is its aspect ratio; the row's max-width is the
        // tiles side by side at 200px tall plus the gap — wider columns stop
        // there, narrower ones shrink every tile together instead of wrapping.
        const row = first.closest('p')!
        expect(row.style.maxWidth).toBe(`${Math.round((2360 / 1506) * 200 + (1256 / 986) * 200 + 6)}px`)
        expect((first.parentElement!.parentElement as HTMLElement).style.flex).toContain(String(2360 / 1506))
        expect(first.style.width).toBe('100%')
        expect(container.querySelectorAll('br')).toHaveLength(0)
    })

    it('keeps a single image at the full 480x360 box, and text paragraphs keep their breaks', async () => {
        const { container } = render(<SpaceRefsProvider refs={refs}><SpaceMarkdown body={`line one\nline two\n\n![wide](${wide})`} /></SpaceRefsProvider>)
        const image = await screen.findByRole('button', { name: 'Preview wide' })
        expect(image.style.width).toBe('480px')
        expect(container.querySelector('p br')).toBeInTheDocument()
    })
})

describe('External link gate', () => {
    // Tunnel and preview hosts are long enough to blow a button's width out
    // past the dialog card, which is what this shape guards.
    const tunnel = '3f8a-2401-4900-1c1a-b5e8-6d31-9f04-a71c.ngrok-free.app'
    const open = vi.fn()

    beforeEach(() => { localStorage.clear(); open.mockReset(); vi.stubGlobal('open', open) })
    afterEach(() => vi.unstubAllGlobals())

    it('elides a long hostname down to its registrable tail, keeping the full one addressable', async () => {
        render(<SpaceMarkdown body={`See [the preview](https://${tunnel}/session/abcdef)`} />)
        fireEvent.click(await screen.findByRole('link', { name: 'the preview' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByText(`https://${tunnel}/session/abcdef`)).toBeVisible()
        const trust = within(dialog).getByRole('button', { name: `Trust ${tunnel}` })
        expect(trust).toHaveAttribute('aria-description', tunnel)
        expect(trust.textContent).not.toContain(tunnel)
        expect(trust.textContent).toMatch(/^Trust ….*\.ngrok-free\.app$/)
        // Enter on a warning must not mean "trust this domain forever".
        await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus())
    })

    it('names a short hostname in full and remembers it once trusted', async () => {
        render(<SpaceMarkdown body="See [the docs](https://example.com/docs)" />)
        fireEvent.click(await screen.findByRole('link', { name: 'the docs' }))
        const trust = screen.getByRole('button', { name: 'Trust example.com' })
        expect(trust.textContent).toBe('Trust example.com')
        fireEvent.click(trust)
        expect(open).toHaveBeenCalledWith('https://example.com/docs')
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        // A trusted domain opens straight through on the next click.
        fireEvent.click(screen.getByRole('link', { name: 'the docs' }))
        expect(open).toHaveBeenCalledTimes(2)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
})

describe('fenced code', () => {
    it('renders a multi-line fence as one code block, every line in it, the prose around it as paragraphs', async () => {
        const { container } = render(<SpaceMarkdown body={'before\n```ts\nconst a = 1\n\nconst b = 2\n```\nafter'} />)
        // The code block is a lazy chunk — it lands a tick after the prose.
        await waitFor(() => expect(container.querySelector('[data-streamdown="code-block-body"]')).toBeTruthy())
        const body = container.querySelector('[data-streamdown="code-block-body"]')!
        expect(body.tagName).toBe('PRE')
        expect(container.querySelector('[data-streamdown="code-block"]')).toHaveAttribute('data-language', 'ts')
        const lines = Array.from(body.querySelectorAll('code > span')).map((line) => line.textContent)
        expect(lines.slice(0, 3)).toEqual(['const a = 1', '', 'const b = 2'])
        expect(container.textContent).not.toContain('```')
        expect(Array.from(container.querySelectorAll('p')).map((p) => p.textContent)).toEqual(['before', 'after'])
    })
})

describe('Space file attachments', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['hello'], { type: 'text/plain' }) }))
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:attachment')
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    })
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

    it('routes attachment clicks to the document panel without opening a modal', async () => {
        const openAttachment = vi.fn()
        render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={openAttachment}>
            <SpaceMarkdown body={`Conversation stays visible\n\n[notes.txt](${blobWireUrl(refs, firstHash, 'notes.txt')})`} />
        </SpaceNavProvider></SpaceRefsProvider>)
        fireEvent.click(await screen.findByRole('button', { name: 'notes.txt' }))
        expect(openAttachment).toHaveBeenCalledWith(expect.stringContaining(firstHash), 'notes.txt')
        expect(screen.getByText('Conversation stays visible')).toBeVisible()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalled()
    })

    it('plays a shared video in the message, named by the link or its text, with the file card under it (2026-11-04)', async () => {
        render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={vi.fn()}>
            <SpaceMarkdown body={`Recording\n\n[Screen recording](${blobWireUrl(refs, firstHash, 'demo.mp4')})\n\n[clip.webm](${blobWireUrl(refs, secondHash)})\n\n[notes.txt](${blobWireUrl(refs, firstHash, 'notes.txt')})`} />
        </SpaceNavProvider></SpaceRefsProvider>)
        const demo = await screen.findByLabelText('demo.mp4')
        expect(demo.tagName).toBe('VIDEO')
        expect(demo).toHaveAttribute('src', expect.stringContaining(firstHash))
        expect(screen.getByRole('button', { name: 'demo.mp4' })).toBeInTheDocument()
        expect(screen.getByLabelText('clip.webm').tagName).toBe('VIDEO')
        expect(document.querySelectorAll('video')).toHaveLength(2)
        // A video the browser can't play leaves just its card.
        fireEvent.error(demo)
        expect(screen.queryByLabelText('demo.mp4')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'demo.mp4' })).toBeInTheDocument()
    })

    it('shows a shared PDF as one card, its name over its first page, and opens the preview from it (2026-12-24)', async () => {
        const openAttachment = vi.fn()
        const fetchMock = vi.fn(async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 }))
        vi.stubGlobal('fetch', fetchMock)
        render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={openAttachment}>
            <SpaceMarkdown body={`Deck\n\n[design doc.pdf](${blobWireUrl(refs, firstHash, 'design doc.pdf')})`} />
        </SpaceNavProvider></SpaceRefsProvider>)
        await waitFor(() => expect(pdfRender).toHaveBeenCalled())
        expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(firstHash), expect.anything())
        expect(screen.getByTestId('pdf-thumbnail')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Preview design doc.pdf' }))
        expect(openAttachment).toHaveBeenCalledWith(expect.stringContaining(firstHash), 'design doc.pdf')
        vi.unstubAllGlobals()
    })

    it('keeps the card\'s header when a shared PDF cannot load', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 404 })))
        render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={vi.fn()}>
            <SpaceMarkdown body={`[report.pdf](${blobWireUrl(refs, firstHash, 'report.pdf')})`} />
        </SpaceNavProvider></SpaceRefsProvider>)
        await waitFor(() => expect(screen.queryByTestId('pdf-thumbnail')).not.toBeInTheDocument())
        expect(screen.getByRole('button', { name: 'Preview report.pdf' })).toBeInTheDocument()
        vi.unstubAllGlobals()
    })

    it('keeps a single uploaded image in the lightbox with save and download actions', async () => {
        const openAttachment = vi.fn()
        render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={openAttachment}>
            <SpaceMarkdown body={`![Photo](${blobWireUrl(refs, firstHash, 'photo.png')})`} />
        </SpaceNavProvider></SpaceRefsProvider>)
        fireEvent.click(await screen.findByRole('button', { name: 'Preview Photo' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('img', { name: 'Photo' })).toBeVisible()
        expect(within(dialog).getByRole('button', { name: 'Download' })).toBeEnabled()
        expect(within(dialog).getByRole('button', { name: 'Save to space files' })).toBeEnabled()
        expect(screen.queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument()
        expect(openAttachment).not.toHaveBeenCalled()
    })

    it('previews in the panel, closes it, and hands saved files to the existing file view', async () => {
        invoke.mockImplementation(async (channel, args) => channel === 'spaces:listAssets'
            ? { entries: [] }
            : { asset: { id: 'A-notes', path: args.input.path, version: 1, updatedAt: '' }, changeSet: {} })
        const onSaved = vi.fn()
        const onDismiss = vi.fn()
        render(<AttachmentColumn src={`app://space-blob/org/${refs.spaceId}/${firstHash}?name=notes.txt`} onSaved={onSaved} onDismiss={onDismiss} />)
        expect(await screen.findByText('hello')).toBeInTheDocument()
        expect(screen.getByRole('region', { name: 'Attachment preview' })).toBeInTheDocument()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Close attachment preview' }))
        expect(onDismiss).toHaveBeenCalledOnce()
        fireEvent.click(screen.getByRole('button', { name: 'Save to space files' }))
        fireEvent.click(screen.getByRole('button', { name: /^Save$/ }))
        // A new file is born by path; the file view then opens the id the org assigned.
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ assetId: 'A-notes', path: 'notes.txt' }))
        expect(invoke).toHaveBeenCalledWith('spaces:createAsset', {
            orgId: refs.orgId, spaceId: refs.spaceId,
            input: { path: 'notes.txt', blob: firstHash, reason: 'saved from chat' },
        })
        expect(invoke).not.toHaveBeenCalledWith('spaces:proposeChange', expect.anything())
        expect(invoke).not.toHaveBeenCalledWith('spaces:saveBlob', expect.anything())
    })

    it('keeps the save dialog open when the filename conflicts', async () => {
        invoke.mockImplementation(async (channel) => channel === 'spaces:listAssets' ? { entries: [{ id: 'A-notes', path: 'notes.txt', version: 1 }] } : { outcome: 'conflict', currentVersion: 1 })
        render(<SpaceRefsProvider refs={refs}><SpaceMarkdown body={`[notes.txt](${blobWireUrl(refs, firstHash, 'notes.txt')})`} /></SpaceRefsProvider>)
        fireEvent.click(await screen.findByRole('button', { name: 'Save to space files' }))
        fireEvent.click(screen.getByRole('button', { name: /^Save$/ }))
        expect(await screen.findByRole('button', { name: 'Keep both' })).toBeEnabled()
        expect(screen.getByRole('textbox', { name: 'File name' })).toHaveValue('notes.txt')
    })
})


describe.each(['carousel', 'standalone'] as const)('%s image preview actions', (kind) => {
    const src = `app://space-blob/org/${refs.spaceId}/${secondHash}?name=second.png`
    async function openPreview() {
        if (kind === 'carousel') {
            render(<SpaceRefsProvider refs={refs}><SpaceNavProvider onOpenFile={vi.fn()} onOpenAttachment={vi.fn()}><SpaceMarkdown body={body} /></SpaceNavProvider></SpaceRefsProvider>)
        } else render(<BlobImage src={src} alt="Second" />)
        fireEvent.click(await screen.findByRole('button', { name: 'Preview Second' }))
        return screen.getByRole('dialog')
    }

    it('opens the save form and saves the selected image without dismissing the preview', async () => {
        invoke.mockImplementation(async (channel, args) => channel === 'spaces:listAssets'
            ? { entries: [] }
            : { asset: { id: 'A-photo', path: args.input.path, version: 1, updatedAt: '' }, changeSet: {} })
        const lightbox = await openPreview()
        expect(lightbox).toHaveClass('titlebar-no-drag')
        const action = within(lightbox).getByRole('button', { name: 'Save to space files' })
        expect(action.parentElement?.parentElement).toHaveClass('titlebar-no-drag', 'top-14')
        fireEvent.click(action)
        const form = screen.getByRole('dialog', { name: 'Save to space files' })
        const input = within(form).getByRole('textbox', { name: 'File name' })
        expect(input).toHaveValue('second.png')
        fireEvent.keyDown(input, { key: 'ArrowLeft' })
        fireEvent.change(input, { target: { value: 'saved-photo.png' } })
        fireEvent.click(within(form).getByRole('button', { name: /^Save$/ }))
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save to space files' })).not.toBeInTheDocument())
        expect(invoke).toHaveBeenCalledWith('spaces:createAsset', {
            orgId: refs.orgId, spaceId: refs.spaceId,
            input: { path: 'saved-photo.png', blob: secondHash, reason: 'saved from chat' },
        })
        expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'Second' })).toBeVisible()
    })

    it('shows download failures and retries the selected image', async () => {
        invoke.mockRejectedValueOnce(new Error('Could not fetch image')).mockResolvedValue({ saved: true })
        const lightbox = await openPreview()
        fireEvent.click(within(lightbox).getByRole('button', { name: 'Download' }))
        expect(await within(lightbox).findByRole('alert')).toHaveTextContent('Could not fetch image')
        fireEvent.click(within(lightbox).getByRole('button', { name: 'Download' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
        expect(invoke).toHaveBeenLastCalledWith('spaces:saveBlob', { orgId: refs.orgId, spaceId: refs.spaceId, hash: secondHash, suggestedName: 'second.png' })
        expect(within(lightbox).queryByRole('alert')).not.toBeInTheDocument()
        expect(lightbox).toBeInTheDocument()
    })
})


// Space references (2026-09-14): a `[#Name](#space:<id>)` token, or the
// contract's canonical https://<org>/s/<spaceId> link, renders as a chip named
// from the reader's OWN listing and opens the space; one they are not in
// renders muted.
describe('Space chips', () => {
    function mount(body: string, nav: Partial<Parameters<typeof SpaceNavProvider>[0]> = {}) {
        const onOpenSpace = vi.fn()
        render(
            <SpaceRefsProvider refs={refs}>
                <SpaceNavProvider onOpenFile={vi.fn()} onOpenSpace={onOpenSpace} {...nav}>
                    <SpaceMarkdown body={body} />
                </SpaceNavProvider>
            </SpaceRefsProvider>,
        )
        return { onOpenSpace }
    }

    it('renders a space token as a #Name chip named from the listing, and opens the space on click', async () => {
        const { onOpenSpace } = mount(`moved to [#design-old](#space:${OTHER_SPACE})`)
        const chip = await screen.findByRole('button', { name: '#Design' })
        fireEvent.click(chip)
        expect(onOpenSpace).toHaveBeenCalledWith('org', OTHER_SPACE)
        expect(screen.queryByText('#design-old')).not.toBeInTheDocument()
    })

    it('names a DM by the other person', async () => {
        mount('see [#dm](#space:01ARZ3NDEKTSV4RRFFQ69G5FC0)')
        expect(await screen.findByRole('button', { name: '#Harsh' })).toBeInTheDocument()
    })

    it('renders a space the reader is not in muted, with the token\u2019s label', async () => {
        const { onOpenSpace } = mount('see [#secret](#space:01ARZ3NDEKTSV4RRFFQ69G5FZZ)')
        const muted = await screen.findByText('#secret')
        expect(muted).toHaveAttribute('title', 'Not available to you')
        expect(screen.queryByRole('button', { name: '#secret' })).not.toBeInTheDocument()
        expect(onOpenSpace).not.toHaveBeenCalled()
    })

    it('renders the canonical space URL as the same chip — and muted for an org the reader is not on', async () => {
        const { onOpenSpace } = mount(`see https://spaces.example.com/s/${OTHER_SPACE} and https://elsewhere.example.com/s/${OTHER_SPACE}`)
        fireEvent.click(await screen.findByRole('button', { name: '#Design' }))
        expect(onOpenSpace).toHaveBeenCalledWith('org', OTHER_SPACE)
        expect(screen.getByText(`https://elsewhere.example.com/s/${OTHER_SPACE}`)).toHaveAttribute('title', 'Not available to you')
        expect(screen.queryByRole('link')).not.toBeInTheDocument()
    })

    it('a member token for an org member outside this space is a clickable chip once the providers carry the org roster', async () => {
        const outside = { id: '01HOUTSIDE', displayName: 'Outside Person', role: 'member' } as unknown as spaces.Member
        render(
            <SpaceMembersProvider members={new Map([[outside.id, outside.displayName]])}>
                <SpaceProfilesProvider members={[outside]} here={new Set()} selfId="me">
                    <SpaceRefsProvider refs={refs}>
                        <SpaceMarkdown body={`ask [@O](#member:${outside.id})`} />
                    </SpaceRefsProvider>
                </SpaceProfilesProvider>
            </SpaceMembersProvider>,
        )
        fireEvent.click(await screen.findByRole('button', { name: '@Outside Person' }))
        expect(await screen.findByRole('dialog')).toHaveTextContent('Outside Person')
    })
})

// Person and message links (2026-09-14): the contract's https://<org>/u/<memberId>
// renders as an @Name chip that opens the DM with them; https://<org>/s/<id>/m/<id>
// as a chip that jumps to the message. Either mutes when the reader is not in
// the org (or the space).
describe('Person and message link chips', () => {
    const MESSAGE = '01ARZ3NDEKTSV4RRFFQ69G5FC0'
    function mount(body: string, nav: Partial<Parameters<typeof SpaceNavProvider>[0]> = {}) {
        const onOpenDirect = vi.fn()
        const onOpenMessage = vi.fn()
        render(
            <SpaceMembersProvider members={new Map([['harsh', 'Harsh Verma']])}>
                <SpaceRefsProvider refs={refs}>
                    <SpaceNavProvider onOpenFile={vi.fn()} onOpenDirect={onOpenDirect} onOpenMessage={onOpenMessage} resolveOrg={(a) => (a === refs.orgAddress ? 'org' : null)} resolveSpace={(a, id) => (a === refs.orgAddress && id === OTHER_SPACE ? 'org' : null)} {...nav}>
                        <SpaceMarkdown body={body} />
                    </SpaceNavProvider>
                </SpaceRefsProvider>
            </SpaceMembersProvider>,
        )
        return { onOpenDirect, onOpenMessage }
    }

    it('renders a person link as an @Name chip named from the roster, and opens the DM on click', async () => {
        const { onOpenDirect } = mount(`ping [@H](https://${refs.orgAddress}/u/harsh)`)
        fireEvent.click(await screen.findByRole('button', { name: '@Harsh Verma' }))
        expect(onOpenDirect).toHaveBeenCalledWith('org', 'harsh')
    })

    it('mutes a person link on an org the reader is not signed into, keeping the label — or the id for a bare URL', async () => {
        const { onOpenDirect } = mount('ping [@Someone](https://elsewhere.example.com/u/x) and https://elsewhere.example.com/u/y')
        const muted = await screen.findAllByTitle('Not available to you')
        expect(muted[0]).toHaveTextContent('@Someone')
        expect(muted[1]).toHaveTextContent('@y')
        expect(screen.queryByRole('button')).toBeNull()
        expect(onOpenDirect).not.toHaveBeenCalled()
    })

    it('renders a message link as a chip that jumps to it — in this space, or another the reader is in', async () => {
        const { onOpenMessage } = mount(`see [the call](https://${refs.orgAddress}/s/${refs.spaceId}/m/${MESSAGE}) and https://${refs.orgAddress}/s/${OTHER_SPACE}/m/${MESSAGE}`)
        fireEvent.click(await screen.findByRole('button', { name: 'the call' }))
        expect(onOpenMessage).toHaveBeenCalledWith('org', refs.spaceId, MESSAGE)
        // A bare URL is labelled "message", not the URL.
        fireEvent.click(await screen.findByRole('button', { name: 'message' }))
        expect(onOpenMessage).toHaveBeenLastCalledWith('org', OTHER_SPACE, MESSAGE)
    })

    it('mutes a message link into a space the reader is not in', async () => {
        const { onOpenMessage } = mount(`see [it](https://${refs.orgAddress}/s/01ARZ3NDEKTSV4RRFFQ69G5FZZ/m/${MESSAGE})`)
        expect(await screen.findByTitle('Not available to you')).toHaveTextContent('it')
        expect(onOpenMessage).not.toHaveBeenCalled()
    })
})

// File links (2026-09-14): a file is named by its asset id. The canonical
// https link carries the id for any space; a relative link in a message
// resolves through the space's listing at render time.
describe('Space file links', () => {
    const ASSET = '01HXAMPLEASSET0000000000A1'
    const entries = [
        { id: ASSET, path: 'decisions/sso.md', version: 2, updatedAt: '' },
        { id: 'A-gone', path: 'old.md', version: 1, updatedAt: '', state: 'deleted' as const },
    ]
    function mount(body: string, nav: Partial<Parameters<typeof SpaceNavProvider>[0]> = {}) {
        const onOpenFile = vi.fn()
        const onOpenSpaceFile = vi.fn()
        render(
            <SpaceRefsProvider refs={refs}>
                <SpaceAssetsProvider entries={entries}>
                    <SpaceNavProvider onOpenFile={onOpenFile} onOpenSpaceFile={onOpenSpaceFile} {...nav}>
                        <SpaceMarkdown body={body} />
                    </SpaceNavProvider>
                </SpaceAssetsProvider>
            </SpaceRefsProvider>,
        )
        return { onOpenFile, onOpenSpaceFile }
    }

    it('opens a canonical /a/<assetId> link to this space by id, titled with the file\u2019s current path', async () => {
        const { onOpenFile } = mount(`see [the decision](${assetWireUrl(refs, ASSET)})`)
        const link = await screen.findByRole('button', { name: 'the decision' })
        expect(link).toHaveAttribute('aria-description', 'decisions/sso.md')
        fireEvent.click(link)
        expect(onOpenFile).toHaveBeenCalledWith(ASSET)
    })

    it('resolves a relative link through the listing (path \u2192 id)', async () => {
        const { onOpenFile } = mount('see [sso](decisions/sso.md)')
        fireEvent.click(await screen.findByRole('button', { name: 'sso' }))
        expect(onOpenFile).toHaveBeenCalledWith(ASSET)
    })

    it('renders a relative link that names no live file as muted text, not an external link', async () => {
        const { onOpenFile } = mount('see [old](old.md) and [nope](missing/thing.md)')
        await screen.findByText('old')
        expect(screen.queryByRole('button', { name: 'old' })).not.toBeInTheDocument()
        expect(screen.queryByRole('link', { name: 'old' })).not.toBeInTheDocument()
        expect(screen.getByText('nope').closest('span[title]')).toHaveAttribute('title', 'No file at missing/thing.md')
        expect(onOpenFile).not.toHaveBeenCalled()
    })

    it('navigates to another space the reader is in for its canonical link', async () => {
        const url = assetWireUrl({ orgAddress: refs.orgAddress, spaceId: OTHER_SPACE }, 'A-there')
        const { onOpenFile, onOpenSpaceFile } = mount(`see [there](${url})`, { resolveSpace: (address, spaceId) => (address === refs.orgAddress && spaceId === OTHER_SPACE ? 'org' : null) })
        fireEvent.click(await screen.findByRole('button', { name: 'there' }))
        expect(onOpenSpaceFile).toHaveBeenCalledWith('org', OTHER_SPACE, 'A-there')
        expect(onOpenFile).not.toHaveBeenCalled()
    })

    it('mutes a canonical link into a space the reader is not in', async () => {
        const url = assetWireUrl({ orgAddress: 'elsewhere.example.com', spaceId: OTHER_SPACE }, 'A-secret')
        const { onOpenFile, onOpenSpaceFile } = mount(`see [secret](${url})`, { resolveSpace: () => null })
        await screen.findByText('secret')
        expect(screen.queryByRole('button', { name: 'secret' })).not.toBeInTheDocument()
        expect(screen.queryByRole('link', { name: 'secret' })).not.toBeInTheDocument()
        expect(screen.getByText('secret').closest('span[title]')).toHaveAttribute('title', 'Not available to you')
        expect(onOpenFile).not.toHaveBeenCalled()
        expect(onOpenSpaceFile).not.toHaveBeenCalled()
    })
})

// 2026-12-05: Streamdown's own mermaid block zoomed on the wheel and its
// fullscreen was trapped in the pane; Spaces draws mermaid itself.
vi.mock('@/components/mermaid-renderer', () => ({ MermaidRenderer: ({ source }: { source: string }) => <svg data-testid="diagram"><title>{source}</title></svg> }))

describe('Spaces mermaid block', () => {
    beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} }) })
    afterEach(() => { vi.unstubAllGlobals() })
    it('draws a mermaid fence in its own frame and expands it in an app-wide dialog', async () => {
        render(<SpaceRefsProvider refs={refs}><SpaceMarkdown body={'Flow:\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n```ts\nconst x = 1\n```'} /></SpaceRefsProvider>)
        const frame = (await screen.findByTestId('diagram')).closest('[data-space-mermaid]')
        expect(frame).not.toBeNull()
        expect(document.querySelector('[data-streamdown="mermaid-block"]')).toBeNull()
        // Other fences keep Streamdown's code block.
        await waitFor(() => expect(document.body.textContent).toContain('const x = 1'))
        fireEvent.click(screen.getByRole('button', { name: 'Expand diagram' }))
        const dialog = await screen.findByRole('dialog')
        expect(within(dialog).getByTestId('diagram')).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
    })
})

describe('Message body first paint', () => {
    // 2026-12-12: streaming mode committed empty and filled in a later transition,
    // so a thread opened on blank rows. Testing Library's render flushes
    // transitions, so this looks at the first commit itself.
    it('has its text in the first commit', () => {
        const el = document.createElement('div')
        const root = createRoot(el)
        flushSync(() => root.render(<SpaceMarkdown body="Hello **Arjun**, this is a message" />))
        expect(el.textContent).toContain('Hello Arjun, this is a message')
        root.unmount()
    })
})

it('uses the current agent role color for a sent mention', () => {
    const agent = { id: 'rook', displayName: 'Rook', kind: 'agent', role: 'member', agentRole: { preset: 'engineering', label: 'Engineering', color: 'blue' } } as spaces.Member
    render(
        <SpaceMembersProvider members={new Map([[agent.id, agent.displayName]])}>
            <SpaceProfilesProvider members={[agent]} here={new Set()} selfId="me">
                <SpaceRefsProvider refs={refs}>
                    <SpaceMarkdown body="ask [@Rook](#member:rook)" />
                </SpaceRefsProvider>
            </SpaceProfilesProvider>
        </SpaceMembersProvider>,
    )
    const chip = screen.getByText('@Rook')
    expect(chip.style.getPropertyValue('--stream-link')).toContain('var(--role-blue)')
    expect(chip.style.getPropertyValue('--stream-mention-wash')).toContain('var(--role-blue)')
})
