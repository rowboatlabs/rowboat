import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PublishDialog } from './publish-dialog'

// The publish dialog is the kit's Dialog (2026-12-08): a dialog to a screen
// reader, focus kept inside it, and Escape closes it as Close does.
beforeEach(() => {
    vi.stubGlobal('ipc', {
        invoke: vi.fn(async (channel: string) => (channel === 'githubAuth:status' ? { signedIn: false } : {})),
        on: () => () => {},
        send: () => {},
    })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the publish dialog', () => {
    it('is a dialog named for the app, and Escape closes it', () => {
        const onClose = vi.fn()
        render(<PublishDialog folder="apps/notes" appName="Notes" published={false} onClose={onClose} onPublished={() => {}} />)
        const dialog = screen.getByRole('dialog', { name: /Publish Notes/ })
        expect(dialog).toContainElement(document.activeElement as HTMLElement)
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        expect(onClose).toHaveBeenCalledTimes(1)
    })
})
