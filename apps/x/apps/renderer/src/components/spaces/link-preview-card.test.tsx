import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A preview for whatever URL the message names.
vi.mock('@/hooks/use-link-preview', () => ({
    useLinkPreview: (url: string | null) => url ? { url, title: 'A page', siteName: 'example', description: 'About it' } : null,
}))

import { MessageLinkPreview, cleanTitle } from './link-preview-card'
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
describe('cleanTitle', () => {
    it('trims what the site line already says', () => {
        expect(cleanTitle('Activity: skeleton rows by replicas-connector[bot] · Pull Request #1633 · rowboatlabs/rowboat', 'GitHub')).toBe('#1633 Activity: skeleton rows')
        expect(cleanTitle('Ved (@vedaudits) on X', 'X (formerly Twitter)')).toBe('Ved (@vedaudits)')
        expect(cleanTitle('Pricing | Linear', 'Linear')).toBe('Pricing')
        expect(cleanTitle('A - B', 'Other')).toBe('A - B')
    })
})
