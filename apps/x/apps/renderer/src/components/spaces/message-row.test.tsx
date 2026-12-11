import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

import { MessageRow } from './message-row'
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

// One-click reactions on the hover bar (2026-12-11, spaces-ux plans/message-quick-reactions.md).
describe('quick reactions', () => {
    const mount = (m: spaces.Message, onReact?: (message: spaces.Message, emoji: string) => void) =>
        render(<MessageRow message={m} memberNames={memberNames} continuation={false} selfMemberId="sam" onReact={onReact} />)

    it('reacts in one click, and shows your own as pressed with a way to take it back', () => {
        const onReact = vi.fn()
        mount(message, onReact)
        // Sam already reacted 👍 (the fixture), so its button undoes it.
        const thumbs = screen.getByRole('button', { name: 'Remove your 👍' })
        expect(thumbs).toHaveAttribute('aria-pressed', 'true')
        fireEvent.click(thumbs)
        expect(onReact).toHaveBeenLastCalledWith(message, '👍')
        const eyes = screen.getByRole('button', { name: 'React with 👀' })
        expect(eyes).toHaveAttribute('aria-pressed', 'false')
        fireEvent.click(eyes)
        expect(onReact).toHaveBeenLastCalledWith(message, '👀')
        for (const emoji of ['❤️', '🎉']) expect(screen.getByRole('button', { name: `React with ${emoji}` })).toBeInTheDocument()
    })

    it('pins and unpins with the pin reaction', () => {
        const onReact = vi.fn()
        mount(message, onReact)
        fireEvent.click(screen.getByRole('button', { name: 'Pin message' }))
        expect(onReact).toHaveBeenLastCalledWith(message, '📌')
        cleanup()
        mount({ ...message, reactions: [{ emoji: '📌', memberIds: ['sam'] }] } as spaces.Message, onReact)
        expect(screen.getByRole('button', { name: 'Unpin message' })).toHaveAttribute('aria-pressed', 'true')
    })

    it('is not there without a way to react (read-only), or on deleted, pending or failed messages', () => {
        mount(message)
        expect(screen.queryByRole('button', { name: /React with/ })).not.toBeInTheDocument()
        for (const over of [{ deletedAt: '2026-09-09T10:00:00Z' }, { pending: true }, { failed: true }]) {
            cleanup()
            mount({ ...message, ...over } as spaces.Message, vi.fn())
            expect(screen.queryByRole('button', { name: /React with|Remove your/ })).not.toBeInTheDocument()
        }
    })
})
