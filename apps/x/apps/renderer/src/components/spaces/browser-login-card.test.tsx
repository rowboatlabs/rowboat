import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@/lib/spaces-invoke', () => ({ invokeSpace: invoke }))

import { BrowserLoginCard } from './browser-login-card'

// The space's browser asking someone to sign in (2026-12-07).

const card = { connectionId: '01M98BYQ4SA9D05W1J38W8RF9A', site: 'linkedin.com', agentId: 'scout' }
const message = { id: 'CARD', spaceId: 'S1', threadRoot: 'ROOT' }
const names = new Map([['scout', 'Scout']])
let open: ReturnType<typeof vi.spyOn>

beforeEach(() => {
    invoke.mockReset()
    open = vi.spyOn(window, 'open').mockReturnValue(null)
})
afterEach(() => {
    cleanup()
    open.mockRestore()
})

describe('the sign-in card', () => {
    it('says who waits on which site, and what signing in means for the space', () => {
        render(<BrowserLoginCard card={card} message={message} orgId="org" memberNames={names} />)
        expect(screen.getByText('Sign in to linkedin.com')).toBeInTheDocument()
        expect(screen.getByText(/Scout is waiting in this space’s browser\. Whatever you sign in to here, every agent in the space can use as that account\./)).toBeInTheDocument()
    })

    it('opens the browser only by asking Harbor for it, in a new window', async () => {
        invoke.mockResolvedValue({ url: 'https://live.test/b' })
        render(<BrowserLoginCard card={card} message={message} orgId="org" memberNames={names} />)
        fireEvent.click(screen.getByRole('button', { name: 'Open browser' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith('https://live.test/b', '_blank', 'noopener,noreferrer'))
        expect(invoke).toHaveBeenCalledWith('spaces:openConnectionBrowser', { orgId: 'org', spaceId: 'S1', connectionId: card.connectionId })
    })

    it('says Harbor’s refusal as worded', async () => {
        invoke.mockRejectedValue(new Error('only a person in the space can open its browser'))
        render(<BrowserLoginCard card={card} message={message} orgId="org" memberNames={names} />)
        fireEvent.click(screen.getByRole('button', { name: 'Open browser' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('only a person in the space can open its browser')
        expect(open).not.toHaveBeenCalled()
    })

    it('tells the agent in the thread, once, by mentioning it', async () => {
        invoke.mockResolvedValue({})
        render(<BrowserLoginCard card={card} message={message} orgId="org" memberNames={names} />)
        fireEvent.click(screen.getByRole('button', { name: 'I’ve signed in' }))
        expect(await screen.findByRole('button', { name: 'Told Scout' })).toBeDisabled()
        expect(invoke).toHaveBeenCalledWith('spaces:postMessage', { orgId: 'org', spaceId: 'S1', threadRoot: 'ROOT', body: "[@Scout](#member:scout) I've signed in to linkedin.com." })
    })
})
