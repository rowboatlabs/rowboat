import { beforeEach, describe, expect, it, vi } from 'vitest'

const invokeSpace = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/spaces-invoke', () => ({ invokeSpace }))
vi.mock('@/components/kit/toast', () => ({ toast }))

import { feedbackCommand } from './feedback-command'

describe('/feedback', () => {
    beforeEach(() => vi.clearAllMocks())

    it('sends the words to the org, and says where they went', async () => {
        invokeSpace.mockResolvedValue({})
        const restore = vi.fn()
        await feedbackCommand({ orgId: 'acme', restore }).run(' search is slow ')
        expect(invokeSpace).toHaveBeenCalledWith('spaces:sendFeedback', { orgId: 'acme', body: 'search is slow' })
        expect(toast.success).toHaveBeenCalledOnce()
        expect(restore).not.toHaveBeenCalled()
    })

    it('hands the text back when it could not be sent', async () => {
        invokeSpace.mockRejectedValue(new Error('try again later'))
        const restore = vi.fn()
        await feedbackCommand({ orgId: 'acme', restore }).run('search is slow')
        expect(restore).toHaveBeenCalledWith('/feedback search is slow')
        expect(toast.error).toHaveBeenCalledWith('Could not send your feedback', { description: 'try again later' })
    })
})
