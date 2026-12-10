import { beforeEach, describe, expect, it, vi } from 'vitest'

// The app's one toast is sonner's, which both apps render (2026-10-15), with
// lib/toast's rule (2026-12-10): a notice with the same words replaces the one
// showing instead of stacking.

const sonner = vi.hoisted(() => Object.assign(vi.fn(), {
    success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), loading: vi.fn(), custom: vi.fn(), promise: vi.fn(), dismiss: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: sonner, Toaster: () => null }))
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }))

const { toast } = await import('./toast')

describe('toast', () => {
    beforeEach(() => vi.clearAllMocks())

    it('draws each kind through sonner, keyed by its kind and its words', () => {
        toast.success('Copied')
        toast.error('Could not join', { description: 'The server is down.' })
        toast('No agent chat for this thread yet')
        expect(sonner.success).toHaveBeenCalledWith('Copied', { id: 'success:Copied' })
        expect(sonner.error).toHaveBeenCalledWith('Could not join', { description: 'The server is down.', id: 'error:Could not join' })
        expect(sonner).toHaveBeenCalledWith('No agent chat for this thread yet', { id: 'message:No agent chat for this thread yet' })
    })

    it('gives the same message the same id, so it replaces rather than stacks', () => {
        toast.error('This invite is not found')
        toast.error('This invite is not found')
        const ids = sonner.error.mock.calls.map((call) => (call[1] as { id: string }).id)
        expect(new Set(ids).size).toBe(1)
    })

    it('keeps an id it is given, and leaves a notice that is not text alone', () => {
        toast.success('Saved', { id: 'save-42' })
        const node = { type: 'span' }
        toast(node as never)
        expect(sonner.success).toHaveBeenCalledWith('Saved', { id: 'save-42' })
        expect(sonner).toHaveBeenCalledWith(node, undefined)
    })
})
