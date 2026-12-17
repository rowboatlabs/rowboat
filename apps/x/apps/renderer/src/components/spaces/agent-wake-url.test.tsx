import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { needsWakeUrl } from '@/lib/agent-wake'
import { WakeUrlForm } from './agent-wake-url'

// A Grok Bot's webhook (2026-12-15, Harshvardhan's review): two fields, saved
// as Harbor's one credential, and Send test saying what to fix.
const invoke = vi.fn()
beforeEach(() => {
    invoke.mockReset()
    ;(window as unknown as { ipc: { invoke: typeof invoke } }).ipc = { invoke }
})

describe('WakeUrlForm', () => {
    it('saves the URL and the key as one credential, then offers Send test', async () => {
        invoke.mockResolvedValueOnce({ credential: { hint: 'api.x.ai', setBy: 'me', setAt: new Date().toISOString() } })
        render(<WakeUrlForm orgId="o" agentId="a" canEdit onSaved={() => undefined} />)
        const save = screen.getByRole('button', { name: /Save/ })
        expect(save).toBeDisabled()
        fireEvent.change(screen.getByLabelText('Webhook URL'), { target: { value: ' https://api.x.ai/hook ' } })
        fireEvent.change(screen.getByLabelText('Webhook key'), { target: { value: 'k123' } })
        expect(screen.getByLabelText('Webhook URL')).not.toHaveAttribute('type', 'password')
        expect(screen.getByLabelText('Webhook key')).toHaveAttribute('type', 'password')
        fireEvent.click(save)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setAgentCredential', { orgId: 'o', agentId: 'a', secret: 'https://api.x.ai/hook k123' }))
        expect(await screen.findByText('api.x.ai')).toBeInTheDocument()
        invoke.mockRejectedValueOnce(new Error('Grok rejected the webhook key. Its owner can paste the key again on its page in Agents.'))
        fireEvent.click(screen.getByRole('button', { name: /Send test/ }))
        expect(await screen.findByRole('alert')).toHaveTextContent('Grok rejected the webhook key')
    })

    it('marks only a webhook agent with no credential as unfinished', () => {
        const agent = { id: 'a', kind: 'agent', displayName: 'Grok Bot', agentKind: 'grok', agentConnection: 'webhook' } as never
        expect(needsWakeUrl({ agent })).toBe(true)
        expect(needsWakeUrl({ agent, credential: { hint: 'x', setBy: 'm', setAt: '' } as never })).toBe(false)
        expect(needsWakeUrl({ agent: { ...(agent as object), agentConnection: 'replicas' } as never })).toBe(false)
    })
})
