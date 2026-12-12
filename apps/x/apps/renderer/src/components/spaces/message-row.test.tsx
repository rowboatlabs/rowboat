import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/spaces/atoms', () => ({
    AgentMark: () => null,
    MemberAvatar: () => <span />,
    MemberProfilePopover: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock('@/components/spaces/space-markdown', () => ({
    SpaceMarkdown: ({ body }: { body: string }) => <p>{body}</p>,
    useSpaceRefs: () => null,
}))
vi.mock('@/components/spaces/link-preview-card', () => ({ MessageLinkPreview: () => null }))
vi.mock('@/components/spaces/poll-card', () => ({ PollCard: () => null }))
vi.mock('@/components/spaces/composer-toolbar', () => ({ FormattingToolbar: () => null }))
vi.mock('@/components/spaces/emoji-picker', () => ({
    EmojiPickerPopover: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

import { FloatingDay, MessageRow } from './message-row'
import { requestEdit, resetEditRequests } from '@/lib/spaces-edit-last'
import { byHint } from '@/test/hint'

afterEach(cleanup)

const message = {
    id: 'message-1',
    spaceId: 'space-1',
    body: 'The proposal is ready for review.',
    author: { memberId: 'alex', actingMode: 'direct' },
    postedAt: '2026-09-09T09:00:00Z',
    reactions: [{ emoji: '👍', memberIds: ['alex', 'sam'] }],
} as spaces.Message
const memberNames = new Map([['alex', 'Alex'], ['sam', 'Sam']])

describe('conversation message interactions', () => {
    it('exposes reaction membership and toggles the original message reaction', () => {
        const onReact = vi.fn()
        render(<MessageRow message={message} memberNames={memberNames} continuation={false} selfMemberId="sam" onReact={onReact} />)
        const reaction = screen.getByRole('button', { name: '👍, 2 reactions, Alex and You, including you' })
        expect(reaction).toHaveAttribute('aria-pressed', 'true')
        fireEvent.click(reaction)
        expect(onReact).toHaveBeenCalledWith(message, '👍')
    })

    it('makes message actions reachable from a focusable row', () => {
        const { container } = render(<MessageRow message={message} memberNames={memberNames} continuation={true} onReact={vi.fn()} />)
        const row = container.querySelector('[data-mid="message-1"]') as HTMLElement
        expect(row).toHaveAttribute('tabindex', '0')
        row.focus()
        expect(row).toHaveFocus()
        expect(screen.getAllByRole('button', { name: 'Add reaction' }).length).toBeGreaterThan(0)
    })

    it('shows a long message\'s summary first, then the full body under it on Show more (2026-10-25)', () => {
        const long = { ...message, body: Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`).join('\n'), summary: 'Fixed token refresh; PR #12' } as spaces.Message
        const { container } = render(<MessageRow message={long} memberNames={memberNames} continuation={false} />)
        expect(screen.getByText('Fixed token refresh; PR #12')).toBeInTheDocument()
        expect(screen.queryByText(/Step 12/)).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
        expect(screen.getByText('Fixed token refresh; PR #12')).toBeInTheDocument()
        expect(screen.getByText(/Step 12/)).toBeInTheDocument()
        expect(container.querySelector('[data-summary]')?.compareDocumentPosition(screen.getByText(/Step 12/))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
        fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
        expect(screen.queryByText(/Step 12/)).not.toBeInTheDocument()
    })

    it('clamps a long message without a summary, and leaves a short one alone', () => {
        const long = { ...message, body: Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`).join('\n') } as spaces.Message
        const { container, rerender } = render(<MessageRow message={long} memberNames={memberNames} continuation={false} />)
        expect(container.querySelector('[data-clamped]')).not.toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
        expect(container.querySelector('[data-clamped]')).toBeNull()
        rerender(<MessageRow message={{ ...message, summary: 'ignored' } as spaces.Message} memberNames={memberNames} continuation={false} />)
        expect(screen.queryByText('ignored')).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
        expect(screen.getByText(message.body)).toBeInTheDocument()
    })

    it('inline, reads Reply and keeps its time at the right edge, always shown (2026-12-05)', () => {
        const reply = { ...message, id: 'reply-1', threadRoot: 'root-1' } as spaces.Message
        const { container } = render(<MessageRow message={reply} memberNames={memberNames} continuation inline timeAside onReplyInThread={vi.fn()} />)
        // Inline there is no thread: the action reads Reply, never Open thread.
        expect(byHint('Reply')).toBeInTheDocument()
        expect(container.querySelector('.spaces-message-time')).toHaveTextContent(/\d/)
    })

    it('opens the existing root from the reply summary without making body clicks navigate', () => {
        const onOpenThread = vi.fn()
        render(<MessageRow message={message} memberNames={memberNames} continuation={false} onOpenThread={onOpenThread}
            thread={{ rootMessageId: message.id, replyCount: 3, lastActivityAt: message.postedAt, archived: false, unreadCount: 0, workingAgents: [] }} />)
        fireEvent.click(screen.getByText(message.body))
        expect(onOpenThread).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: /3 replies.*Last reply/ }))
        expect(onOpenThread).toHaveBeenCalledWith(message.id)
    })

    it('tints the reply line while its thread is open (spaces redesign 2026-10-21)', () => {
        const thread = { rootMessageId: message.id, replyCount: 3, lastActivityAt: message.postedAt, archived: false, unreadCount: 0, workingAgents: [] }
        const { rerender } = render(<MessageRow message={message} memberNames={memberNames} continuation={false} onOpenThread={vi.fn()} thread={thread} />)
        const line = () => screen.getByRole('button', { name: /3 replies/ })
        expect(line()).not.toHaveAttribute('data-open')
        rerender(<MessageRow message={message} memberNames={memberNames} continuation={false} onOpenThread={vi.fn()} thread={thread} threadOpen />)
        expect(line()).toHaveAttribute('data-open')
    })

    it('plays the arrival entrance once, then drops it', () => {
        const { container } = render(<MessageRow message={message} memberNames={memberNames} continuation={false} arriving />)
        const row = container.querySelector('[data-mid="message-1"]') as HTMLElement
        expect(row).toHaveClass('spaces-message--arriving')
        // jsdom has no AnimationEvent, so React listens on the prefixed name.
        fireEvent(row, new Event('webkitAnimationEnd', { bubbles: true }))
        expect(row).not.toHaveClass('spaces-message--arriving')
    })

    it('keeps unconfirmed messages free of server actions', () => {
        const { container } = render(<MessageRow message={{ ...message, pending: true }} memberNames={memberNames} continuation={false} onReact={vi.fn()} onReplyInThread={vi.fn()} />)
        expect(screen.queryByRole('button', { name: 'Add reaction' })).not.toBeInTheDocument()
        expect(container.querySelector('[data-mid]')).not.toHaveAttribute('tabindex')
    })
})

// The floating day (2026-12-11, "calm session view" in rowboat): the chip of
// the last divider scrolled above the stream's top, and nothing before any has.
describe('the floating day', () => {
    afterEach(cleanup)

    function stream(dividers: Array<[string, number]>) {
        const el = document.createElement('div')
        el.getBoundingClientRect = () => ({ top: 100, bottom: 600 }) as DOMRect
        for (const [label, bottom] of dividers) {
            const d = document.createElement('div')
            d.dataset.dayDivider = label
            d.getBoundingClientRect = () => ({ top: bottom - 30, bottom }) as DOMRect
            el.appendChild(d)
        }
        return { current: el }
    }

    it('shows the day of the rows at the top once its divider has scrolled away', () => {
        render(<FloatingDay scrollRef={stream([['Yesterday', 40], ['Today', 90], ['Tomorrow', 300]])} />)
        expect(screen.getByText('Today')).toBeInTheDocument()
        expect(screen.queryByText('Yesterday')).toBeNull()
    })

    it('shows nothing while the first divider is still on screen, or while hidden', () => {
        render(<FloatingDay scrollRef={stream([['Today', 300]])} />)
        expect(screen.queryByText('Today')).toBeNull()
        cleanup()
        render(<FloatingDay scrollRef={stream([['Today', 40]])} hidden />)
        expect(screen.queryByText('Today')).toBeNull()
    })
})

// ↑ in an empty composer edits your last message (2026-12-11, spaces-ux plans/up-arrow-to-edit.md).
vi.mock('@/components/spaces/edit-box', () => ({
    MessageEditBox: ({ onSave, onCancel }: { onSave: () => void; onCancel: () => void }) => (
        <div role="group" aria-label="Edit box"><button onClick={onSave}>Save</button><button onClick={onCancel}>Cancel</button></div>
    ),
}))
describe('edit on request', () => {
    afterEach(resetEditRequests)
    const own = { ...message, author: { memberId: 'sam', actingMode: 'direct' } } as spaces.Message
    const mount = (m: spaces.Message, scope = 'stream') =>
        render(<MessageRow message={m} memberNames={memberNames} continuation={false} selfMemberId="sam" onEdit={vi.fn()} editScope={scope} />)

    it('opens on a request for its pane, and hands the focus back when cancelled', async () => {
        const done = vi.fn()
        mount(own)
        act(() => requestEdit('stream', own.id, done))
        expect(screen.getByRole('group', { name: 'Edit box' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByRole('group', { name: 'Edit box' })).not.toBeInTheDocument()
        await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    })

    it('hands the focus back when saved', async () => {
        const done = vi.fn()
        mount(own)
        act(() => requestEdit('stream', own.id, done))
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    })

    it('stays shut for a request meant for another pane, or for a message that is not yours', () => {
        mount(own, 'thread:message-1')
        act(() => requestEdit('stream', own.id, vi.fn()))
        expect(screen.queryByRole('group', { name: 'Edit box' })).not.toBeInTheDocument()
        cleanup()
        mount(message)
        act(() => requestEdit('stream', message.id, vi.fn()))
        expect(screen.queryByRole('group', { name: 'Edit box' })).not.toBeInTheDocument()
    })
})
