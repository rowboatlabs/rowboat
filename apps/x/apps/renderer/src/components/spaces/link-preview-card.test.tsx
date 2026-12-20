import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A preview for whatever URL the message names.
const previewOf = vi.hoisted(() => (url: string | null) => url ? { url, title: 'A page', siteName: 'example', description: 'About it' } : null)
vi.mock('@/hooks/use-link-preview', () => ({
    useLinkPreview: previewOf,
    // A "slow" URL is still being fetched.
    useLinkPreviewState: (url: string | null) => url?.includes('slow') ? undefined : previewOf(url),
}))

import { ComposerLinkPreviews, MessageLinkPreview } from './link-preview-card'
import { cleanTitle } from '@/lib/spaces-unfurl'
import { trustDomain } from '@/lib/trusted-domains'

// The preview card asks the same question as the link in the message
// (2026-12-10): it had opened an untrusted link without the gate.
describe('a link preview', () => {
    const open = vi.fn()
    beforeEach(() => { localStorage.clear(); open.mockReset(); vi.stubGlobal('open', open) })
    afterEach(() => { cleanup(); vi.unstubAllGlobals() })

    it('asks before opening a link to a domain not trusted yet', () => {
        render(<MessageLinkPreview body="See https://untrusted.example/page" />)
        fireEvent.click(screen.getByRole('button', { name: 'A page' }))
        expect(open).not.toHaveBeenCalled()
        expect(screen.getByRole('dialog', { name: 'Leaving Rowboat' })).toHaveTextContent('https://untrusted.example/page')
        fireEvent.click(screen.getByRole('button', { name: 'Open link' }))
        expect(open).toHaveBeenCalledWith('https://untrusted.example/page')
    })

    it('opens a trusted domain straight away', () => {
        trustDomain('trusted.example')
        render(<MessageLinkPreview body="See https://trusted.example/page" />)
        fireEvent.click(screen.getByRole('button', { name: 'A page' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(open).toHaveBeenCalledWith('https://trusted.example/page')
    })
})

// 2026-12-12: titles as Slack shows them, without the site's name repeated.
// Cards the message carries (2026-12-20): Harbor fetched them after the post,
// so the card is drawn from the message, and its image placed from its size
// before it loads; the fetch is only for a link the message has no card for.
describe('a card the message carries', () => {
    afterEach(() => { cleanup() })

    it('is drawn from the message, its wide image placed as a banner before it loads', () => {
        const { container } = render(
            <MessageLinkPreview
                body="See https://carried.example/a and https://fetched.example/b"
                previews={[{ url: 'https://carried.example/a', title: 'Carried', imageUrl: 'https://carried.example/i.png', imageWidth: 1200, imageHeight: 600 }]}
            />,
        )
        expect(screen.getByRole('button', { name: 'Carried' })).toBeTruthy()
        // The other link falls back to the fetch (the mock answers 'A page').
        expect(screen.getByRole('button', { name: 'A page' })).toBeTruthy()
        const img = container.querySelector('img[src="https://carried.example/i.png"]')!
        expect(img.getAttribute('width')).toBe('1200')
        expect(img.className).toContain('max-h-[240px]')
    })

    it('a square image is a thumbnail', () => {
        const { container } = render(
            <MessageLinkPreview body="https://carried.example/sq" previews={[{ url: 'https://carried.example/sq', title: 'Square', imageUrl: 'https://carried.example/s.png', imageWidth: 400, imageHeight: 400 }]} />,
        )
        expect(container.querySelector('img[src="https://carried.example/s.png"]')!.className).toContain('size-20')
    })
})

describe('cleanTitle', () => {
    it('trims what the site line already says', () => {
        expect(cleanTitle('Activity: skeleton rows by replicas-connector[bot] · Pull Request #1633 · rowboatlabs/rowboat', 'GitHub')).toBe('#1633 Activity: skeleton rows')
        expect(cleanTitle('Ved (@vedaudits) on X', 'X (formerly Twitter)')).toBe('Ved (@vedaudits)')
        expect(cleanTitle('Pricing | Linear', 'Linear')).toBe('Pricing')
        expect(cleanTitle('A - B', 'Other')).toBe('A - B')
    })
})

// 2026-12-14: a pasted link shows its card's shape at once, then the card.
describe('the composer preview', () => {
    afterEach(cleanup)
    it('shows a placeholder while loading and the card once it arrives', () => {
        render(<ComposerLinkPreviews urls={['https://slow.example/a', 'https://fast.example/b']} onRemove={vi.fn()} />)
        expect(screen.getByLabelText('Loading preview')).toBeTruthy()
        expect(screen.getByText('A page')).toBeTruthy()
    })
})
