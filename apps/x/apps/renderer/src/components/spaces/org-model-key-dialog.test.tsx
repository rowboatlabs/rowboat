import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrgModelKeyDialog } from './org-model-key-dialog'

// The org's own OpenRouter key (2026-12-20): an admin pastes it once, sees only its last characters after, picks the model, or removes it.

const org = { id: 'org-1', name: 'Rowboat Labs' }
const invoke = vi.fn()
let modelKey: { provider: 'openrouter'; keyHint: string; model: string; setBy: string; setAt: string } | undefined
beforeEach(() => {
    invoke.mockReset()
    modelKey = undefined
    invoke.mockImplementation(async (channel: string, args: { key?: string; model?: string }) => {
        if (channel === 'spaces:getOrgModelKey') return modelKey ? { modelKey } : {}
        if (channel === 'spaces:listOrgModels') return { models: [{ id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT-6.2 Sol' }, { id: 'openai/gpt-6-luna', name: 'OpenAI: GPT-6 Luna' }] }
        if (channel === 'spaces:setOrgModelKey') {
            if (args.key === 'bad') throw new Error('OpenRouter refused this key. Check it and try again.')
            modelKey = { provider: 'openrouter', keyHint: args.key ? `…${args.key.slice(-4)}` : modelKey!.keyHint, model: args.model ?? 'openai/gpt-6.2-sol', setBy: 'ramnique', setAt: '2026-12-20T00:00:00.000Z' }
            return { modelKey }
        }
        if (channel === 'spaces:clearOrgModelKey') { modelKey = undefined; return {} }
        throw new Error(`unexpected ${channel}`)
    })
    Object.assign(window, { ipc: { invoke, on: () => () => {} } })
})
afterEach(cleanup)

it('saves a pasted key, then shows its last characters and the model chosen for it, never the key', async () => {
    render(<OrgModelKeyDialog org={org} onClose={() => {}} />)
    const field = await screen.findByLabelText('API key')
    expect(field).toHaveAttribute('type', 'password')
    fireEvent.change(field, { target: { value: ' sk-or-v1-secret-abcd ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect(await screen.findByText('…abcd')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('spaces:setOrgModelKey', { orgId: 'org-1', key: 'sk-or-v1-secret-abcd' })
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai/gpt-6.2-sol'))
    expect(screen.getByLabelText('Replace the key')).toHaveValue('')
    expect(document.body.textContent).not.toContain('sk-or-v1-secret-abcd')
})

it('says why a key was refused and keeps nothing', async () => {
    render(<OrgModelKeyDialog org={org} onClose={() => {}} />)
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'bad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('OpenRouter refused this key')
    expect(screen.queryByLabelText('Model')).toBeNull()
})

it('changes the model to one the key reaches, and removes the key', async () => {
    modelKey = { provider: 'openrouter', keyHint: '…wxyz', model: 'openai/gpt-6.2-sol', setBy: 'ramnique', setAt: '2026-12-20T00:00:00.000Z' }
    render(<OrgModelKeyDialog org={org} onClose={() => {}} />)
    const select = await screen.findByLabelText('Model')
    await screen.findByRole('option', { name: 'OpenAI: GPT-6 Luna' })
    fireEvent.change(select, { target: { value: 'openai/gpt-6-luna' } })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setOrgModelKey', { orgId: 'org-1', model: 'openai/gpt-6-luna' }))
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('openai/gpt-6-luna'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
    expect(await screen.findByLabelText('API key')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('spaces:clearOrgModelKey', { orgId: 'org-1' })
})
