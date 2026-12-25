import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { SpacePublicAccess } from './space-public-access'

afterEach(cleanup)

const show = (publicAccess: spaces.PublicAccess | undefined, agentName?: string) => {
    const invoke = vi.fn(async () => ({}))
    ;(window as unknown as { ipc: unknown }).ipc = { invoke }
    const ask = vi.fn()
    const perform = vi.fn(async (run: () => Promise<unknown>) => { await run() })
    render(<SpacePublicAccess org={{ id: 'o', address: 'acme.test' }} space={{ id: 'S', name: 'Lobby', ...(publicAccess ? { publicAccess } : {}) } as spaces.Space} agentName={agentName} disabled={false} ask={ask} perform={perform} />)
    const [read, post, agents] = screen.getAllByRole('switch') as HTMLButtonElement[]
    return { invoke, ask, read: read!, post: post!, agents: agents! }
}

describe('the public access switches', () => {
    it('start off, each waiting for the one before it', () => {
        const s = show(undefined, 'Scout')
        expect([s.read, s.post, s.agents].map((x) => [x.getAttribute('aria-checked'), x.disabled])).toEqual([['false', false], ['false', true], ['false', true]])
        expect(screen.queryByRole('button', { name: 'Copy public link' })).toBeNull()
    })

    it('ask before the history is shown to the world', async () => {
        const s = show(undefined)
        fireEvent.click(s.read)
        expect(s.invoke).not.toHaveBeenCalled()
        const confirmation = s.ask.mock.calls[0]![0]
        expect(confirmation.description).toContain('from the first one')
        await confirmation.run()
        expect(s.invoke).toHaveBeenCalledWith('spaces:setSpacePublicAccess', { orgId: 'o', spaceId: 'S', read: true })
    })

    it('change one at a time, and a setting outlives the one it needs', () => {
        const s = show({ read: true, post: false, agents: true }, 'Scout')
        expect([s.agents.getAttribute('aria-checked'), s.agents.disabled]).toEqual(['true', true])
        fireEvent.click(s.post)
        expect(s.invoke).toHaveBeenCalledWith('spaces:setSpacePublicAccess', { orgId: 'o', spaceId: 'S', post: true })
    })

    it('need the space’s own agent for the third', () => {
        const s = show({ read: true, post: true, agents: false })
        expect(s.agents.disabled).toBe(true)
        expect(screen.getByText(/Turn on the space agent first/)).toBeTruthy()
    })
})
