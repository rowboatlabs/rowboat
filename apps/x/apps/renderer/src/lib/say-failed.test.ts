import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
import { toast } from '@/components/kit/toast'
import { clearToasts } from '@/test/toast'
import { failed, reasonOf, sayFailed, sayUncaughtWriteFailures } from './say-failed'

// A person's action that fails says so (2026-12-11): what failed, and why.
describe('sayFailed', () => {
    beforeEach(() => { clearToasts(); vi.spyOn(console, 'error').mockImplementation(() => {}) })
    afterEach(() => vi.restoreAllMocks())

    it('says what failed, with the error’s own words as why', () => {
        sayFailed('Could not save the note', new Error('The disk is full.'))
        expect(toast.error).toHaveBeenCalledWith('Could not save the note', { description: 'The disk is full.' })
        expect(console.error).toHaveBeenCalled()
    })

    it('says only what failed when there is no why, or the why repeats it', () => {
        sayFailed('Could not send the message', undefined)
        sayFailed('Could not delete the chat', 'Could not delete the chat')
        expect(toast.error).toHaveBeenNthCalledWith(1, 'Could not send the message', undefined)
        expect(toast.error).toHaveBeenNthCalledWith(2, 'Could not delete the chat', undefined)
    })

    it('is a promise’s catch, as failed()', async () => {
        await Promise.reject(new Error('offline')).catch(failed('Could not rename the chat'))
        expect(toast.error).toHaveBeenCalledWith('Could not rename the chat', { description: 'offline' })
    })
})

// Electron wraps a handler's error; a person reads only the handler's words.
describe('reasonOf', () => {
    it('drops Electron’s wrapper', () => {
        expect(reasonOf(new Error("Error invoking remote method 'sessions:delete': Error: ENOENT: no such file"))).toBe('ENOENT: no such file')
        expect(reasonOf(new Error("Error invoking remote method 'spaces:renameSpace': SpacesRequestError: Name taken"))).toBe('Name taken')
        expect(reasonOf('offline')).toBe('offline')
        expect(reasonOf({})).toBe('')
    })

    it('says the handler’s words in the toast', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        clearToasts()
        sayFailed('Could not delete the chat', new Error("Error invoking remote method 'sessions:delete': Error: ENOENT: no such file"))
        expect(toast.error).toHaveBeenCalledWith('Could not delete the chat', { description: 'ENOENT: no such file' })
    })
})

// The backstop: a write nobody caught says so; a read, or anything else, does not.
describe('sayUncaughtWriteFailures', () => {
    const reject = (target: EventTarget, reason: unknown) => {
        const event = new Event('unhandledrejection') as Event & { reason: unknown }
        event.reason = reason
        target.dispatchEvent(event)
    }

    it('says an uncaught write failed, in the handler’s words', () => {
        clearToasts()
        const target = new EventTarget()
        const stop = sayUncaughtWriteFailures(target as unknown as Window)
        reject(target, new Error("Error invoking remote method 'todo:addItem': Error: The disk is full."))
        expect(toast.error).toHaveBeenCalledWith('That did not work', { description: 'The disk is full.' })
        stop()
        reject(target, new Error("Error invoking remote method 'todo:addItem': Error: The disk is full."))
        expect(toast.error).toHaveBeenCalledTimes(1)
    })

    it('leaves reads and other rejections alone', () => {
        clearToasts()
        const target = new EventTarget()
        const stop = sayUncaughtWriteFailures(target as unknown as Window)
        reject(target, new Error("Error invoking remote method 'todo:get': Error: The disk is full."))
        reject(target, new Error('play() failed because the user didn’t interact with the document first.'))
        reject(target, 'nope')
        expect(toast.error).not.toHaveBeenCalled()
        stop()
    })
})
