import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CatalogTab } from './catalog'

// The catalog's dialogs are the kit's Dialog (2026-12-08): Escape closes one,
// and the URL dialog is a form, so Enter previews.
const invoke = vi.fn(async (channel: string) => {
    if (channel === 'apps:catalogIndex') return { records: [] }
    if (channel === 'apps:list') return { apps: [] }
    if (channel === 'apps:catalogStars') return { stars: {}, starred: {} }
    return {}
})
beforeEach(() => {
    invoke.mockClear()
    vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('install from a URL', () => {
    it('previews on Enter, from the field', async () => {
        render(<CatalogTab onInstalled={() => {}} />)
        fireEvent.click(await screen.findByRole('button', { name: /From URL/ }))
        const dialog = screen.getByRole('dialog', { name: 'Install from URL' })
        const field = screen.getByRole('textbox', { name: 'Bundle URL' })
        expect(dialog).toContainElement(field)
        fireEvent.change(field, { target: { value: 'https://example.com/notes.rowboat-app' } })
        fireEvent.submit(field.closest('form')!)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('apps:installFromUrl', { url: 'https://example.com/notes.rowboat-app', confirmed: false }))
    })

    it('closes on Escape without previewing', async () => {
        render(<CatalogTab onInstalled={() => {}} />)
        fireEvent.click(await screen.findByRole('button', { name: /From URL/ }))
        fireEvent.keyDown(screen.getByRole('textbox', { name: 'Bundle URL' }), { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        expect(invoke).not.toHaveBeenCalledWith('apps:installFromUrl', expect.anything())
    })
})
