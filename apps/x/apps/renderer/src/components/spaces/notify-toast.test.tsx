import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

// The in-app card for the org's notify frames (2026-12-10): shown while the
// app is focused, never for the place already open, and a click opens it.

let deliver: (event: spaces.SpacesBusEvent) => void = () => {}
vi.mock('@/lib/spaces-feed', () => ({
    subscribeSpacesFeed: (fn: typeof deliver) => {
        deliver = fn
        return () => { deliver = () => {} }
    },
}))
const custom = vi.fn()
const dismiss = vi.fn()
vi.mock('@/components/kit/toast', () => ({ toast: { custom: (...args: unknown[]) => custom(...args), dismiss: (...args: unknown[]) => dismiss(...args) } }))

const { huddleWarmBody } = await import('@/lib/huddle-ask')
const { NotifyCard } = await import('./notify-toast')
const { useNotifyToasts } = await import('@/hooks/use-notify-toasts')
const { isViewing, senderName, shouldToast, targetOfFrame } = await import('@/lib/spaces-notify-toast')
type NotifyFrame = import('@/lib/spaces-notify-toast').NotifyFrame

const reply = {
    kind: 'notify', spaceId: 'S', threadRootId: 'R', messageId: 'M', reason: 'mention',
    author: { memberId: 'A', actingMode: 'direct' }, title: 'Gagan mentioned you · launch', body: 'ship it?', at: '2026-12-10T00:00:00Z',
} as NotifyFrame
const root = { ...reply, threadRootId: undefined, title: 'Gagan · launch' } as NotifyFrame

afterEach(cleanup)

describe('where you already are', () => {
    it('a reply is seen in its open thread, a root in the stream', () => {
        expect(isViewing({ orgId: 'O', spaceId: 'S', rail: { kind: 'thread', rootMessageId: 'R' } }, 'O', reply)).toBe(true)
        expect(isViewing({ orgId: 'O', spaceId: 'S', rail: { kind: 'general' } }, 'O', reply)).toBe(false)
        expect(isViewing({ orgId: 'O', spaceId: 'S', rail: { kind: 'general' } }, 'O', root)).toBe(true)
        expect(isViewing({ orgId: 'O', spaceId: 'S', rail: { kind: 'files' } }, 'O', root)).toBe(false)
        expect(isViewing({ orgId: 'O', spaceId: 'T', rail: { kind: 'general' } }, 'O', root)).toBe(false)
        expect(isViewing({ orgId: 'P', spaceId: 'S', rail: { kind: 'general' } }, 'O', root)).toBe(false)
        expect(isViewing(null, 'O', root)).toBe(false)
    })

    it('shows only while focused; the background has the OS notification', () => {
        expect(shouldToast(null, 'O', reply, true)).toBe(true)
        expect(shouldToast(null, 'O', reply, false)).toBe(false)
    })

    it('opens the thread a reply is in, or the stream', () => {
        expect(targetOfFrame('O', reply)).toEqual({ orgId: 'O', spaceId: 'S', rail: { kind: 'thread', rootMessageId: 'R' }, messageId: 'M' })
        expect(targetOfFrame('O', root).rail).toEqual({ kind: 'general' })
    })

    it('names the sender from the roster, else from the title', () => {
        expect(senderName(reply)).toBe('Gagan')
        expect(senderName({ ...reply, title: 'Gagan replied in a thread · launch' })).toBe('Gagan')
        expect(senderName({ ...reply, title: 'Gagan' })).toBe('Gagan')
        expect(senderName(reply, new Map([['A', { id: 'A', displayName: 'Gagan K' } as spaces.Member]]))).toBe('Gagan K')
    })
})

describe('the card', () => {
    it('shows the title and excerpt; a click opens, the X dismisses', () => {
        const onOpen = vi.fn()
        const onClose = vi.fn()
        render(<NotifyCard orgId="O" frame={reply} onOpen={onOpen} onClose={onClose} />)
        expect(screen.getByText('Gagan mentioned you · launch')).toBeInTheDocument()
        expect(screen.getByText('ship it?')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /Open$/ }))
        expect(onOpen).toHaveBeenCalledOnce()
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
        expect(onClose).toHaveBeenCalledOnce()
    })
})

describe('useNotifyToasts', () => {
    let focused = true
    beforeEach(() => {
        custom.mockClear()
        dismiss.mockClear()
        focused = true
        vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
    })

    it('toasts a frame for elsewhere once per message, and opens it on click', () => {
        const onOpen = vi.fn()
        renderHook(() => useNotifyToasts({ place: { orgId: 'O', spaceId: 'T', rail: { kind: 'general' } }, rosters: new Map(), onOpen }))
        act(() => deliver({ orgId: 'O', frame: reply }))
        expect(custom).toHaveBeenCalledOnce()
        const [renderCard, options] = custom.mock.calls[0] as [(id: string) => React.ReactElement, { id: string }]
        expect(options.id).toBe('notify:O/M')
        render(renderCard('t1'))
        fireEvent.click(screen.getByRole('button', { name: /Open$/ }))
        expect(dismiss).toHaveBeenCalledWith('t1')
        expect(onOpen).toHaveBeenCalledWith(targetOfFrame('O', reply))
    })

    it('shows no card for an agent’s "Ready." to a huddle starting, only to anything else (2026-12-20)', async () => {
        const invoke = vi.fn(async (_c: string, { rootMessageId }: { rootMessageId: string }) => ({ root: { body: rootMessageId === 'HUDDLE' ? huddleWarmBody({ id: 'A', name: 'mimi' }) : 'Tell me when the build is up.' } }))
        vi.stubGlobal('ipc', { invoke })
        renderHook(() => useNotifyToasts({ place: null, rosters: new Map(), onOpen: vi.fn() }))
        act(() => deliver({ orgId: 'O', frame: { ...reply, threadRootId: 'HUDDLE', messageId: 'M1', body: 'Ready.' } }))
        act(() => deliver({ orgId: 'O', frame: { ...reply, threadRootId: 'ASK', messageId: 'M2', body: 'Ready.' } }))
        await vi.waitFor(() => expect(custom).toHaveBeenCalled())
        expect(custom.mock.calls.map((c) => (c[1] as { id: string }).id)).toEqual(['notify:O/M2'])
        vi.unstubAllGlobals()
    })

    it('stays quiet in the open thread, in the background, and for other frames', () => {
        renderHook(() => useNotifyToasts({ place: { orgId: 'O', spaceId: 'S', rail: { kind: 'thread', rootMessageId: 'R' } }, rosters: new Map(), onOpen: vi.fn() }))
        act(() => deliver({ orgId: 'O', frame: reply }))
        focused = false
        act(() => deliver({ orgId: 'O', frame: { ...reply, threadRootId: 'X' } }))
        focused = true
        act(() => deliver({ orgId: 'O', frame: { kind: 'read_mark' } as unknown as spaces.ServerFrame }))
        expect(custom).not.toHaveBeenCalled()
    })
})
