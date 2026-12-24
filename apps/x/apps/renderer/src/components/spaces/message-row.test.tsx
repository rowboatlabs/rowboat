import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('@/components/spaces/composer-toolbar', () => ({ FormattingToolbar: () => null, RichFormattingToolbar: () => null }))
vi.mock('@/components/spaces/emoji-picker', () => ({
    EmojiPickerPopover: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

import { huddleWarmBody } from '@/lib/huddle-ask'
import { FloatingDay, MessageRow } from './message-row'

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

    it('shows the message that wakes an agent for a huddle as one line, with no thread to open (2026-12-20)', () => {
        const woke = { ...message, body: huddleWarmBody({ id: 'A1', name: 'mimi' }), reactions: [], replyCount: 1, replyAuthors: ['A1'] } as unknown as spaces.Message
        const thread = { rootMessageId: message.id, replyCount: 1, lastActivityAt: message.postedAt, archived: false, unreadCount: 1, workingAgents: [] }
        const { rerender } = render(<MessageRow message={woke} memberNames={memberNames} continuation={false} thread={thread} onOpenThread={vi.fn()} />)
        expect(screen.getByText('Huddle started')).toBeInTheDocument()
        expect(screen.queryByText(/reply with just/)).toBeNull()
        expect(screen.queryByText(/1 reply/)).toBeNull()
        rerender(<MessageRow message={{ ...woke, replyCount: 3, replyAuthors: ['alex', 'A1'] }} memberNames={memberNames} continuation={false} thread={{ ...thread, replyCount: 3 }} onOpenThread={vi.fn()} />)
        expect(screen.getByText(/3 replies/)).toBeInTheDocument()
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

    it('opens a long message in full under the thread\'s Expand all, and follows the toggle back (2026-12-14)', () => {
        const long = { ...message, body: Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`).join('\n') } as spaces.Message
        const { container, rerender } = render(<MessageRow message={long} memberNames={memberNames} continuation={false} expandLong />)
        expect(container.querySelector('[data-clamped]')).toBeNull()
        expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
        rerender(<MessageRow message={long} memberNames={memberNames} continuation={false} expandLong={false} />)
        expect(container.querySelector('[data-clamped]')).not.toBeNull()
    })

    it('inline, reads Reply and keeps its time at the right edge, always shown (2026-12-05)', () => {
        const reply = { ...message, id: 'reply-1', threadRoot: 'root-1' } as spaces.Message
        const { container } = render(<MessageRow message={reply} memberNames={memberNames} continuation inline timeAside onReplyInThread={vi.fn()} />)
        // Inline there is no thread: the action reads Reply, never Open thread.
        expect(screen.getByRole('button', { name: 'Reply' })).toBeInTheDocument()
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

describe('a mirrored message’s Slack counterpart (harbor spec §8 Slack channels, 2026-12-10)', () => {
    const permalink = 'https://acme.slack.com/archives/C0456SUPPORT/p1765360000000100'
    const sent = { ...message, slackSource: { direction: 'out', workspace: { id: 'T0123ACME', domain: 'acme.slack.com' }, channelId: 'C0456SUPPORT', ts: '1765360000.000100', permalink } } as spaces.Message

    it('marks a message sent to Slack by its time, and opens it in Slack from the mark and the menu', () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        try {
            render(<MessageRow message={sent} memberNames={memberNames} continuation={false} onReact={vi.fn()} onCopyLink={vi.fn()} />)
            fireEvent.click(screen.getByRole('button', { name: 'Sent to Slack. Open in Slack' }))
            expect(open).toHaveBeenCalledWith(permalink, '_blank', 'noopener,noreferrer')

            fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter' })
            fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Slack' }))
            expect(open).toHaveBeenCalledTimes(2)
        } finally {
            open.mockRestore()
        }
    })

    it('builds the address from the workspace when Harbor sent none, and leaves a message from nowhere unmarked', () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        try {
            const reply = { direction: 'in', workspace: { id: 'T0123ACME', domain: 'acme.slack.com' }, channelId: 'C0456SUPPORT', ts: '1765360000.000100', threadTs: '1765350000.000100' } as const
            const { rerender } = render(<MessageRow message={{ ...message, slackSource: reply } as spaces.Message} memberNames={memberNames} continuation={false} />)
            fireEvent.click(screen.getByRole('button', { name: 'From Slack. Open in Slack' }))
            expect(open).toHaveBeenCalledWith(`${permalink}?thread_ts=1765350000.000100&cid=C0456SUPPORT`, '_blank', 'noopener,noreferrer')
            rerender(<MessageRow message={message} memberNames={memberNames} continuation={false} />)
            expect(screen.queryByRole('button', { name: /Open in Slack/ })).not.toBeInTheDocument()
        } finally {
            open.mockRestore()
        }
    })
})

// The floating day (2026-12-11, "calm session view" in rowboat): the chip of
// the last divider scrolled above the stream's top, and nothing before any has.
// 2026-12-19, plans/message-edit-focus.md: Edit from a menu lands the focus in
// the edit box, and the end of an edit hands it to the pane's composer.
describe('editing from a menu', () => {
    const mine = { ...message, author: { memberId: 'sam', actingMode: 'direct' } } as spaces.Message
    const editing = () => document.activeElement?.closest('.space-composer-edit')
    const inComposer = () => document.activeElement?.id === 'pane-composer'
    let restore: () => void
    beforeEach(() => {
        // jsdom has no layout; the editor measures the caret when it focuses.
        const scroll = Element.prototype.scrollIntoView
        Element.prototype.scrollIntoView = () => {}
        Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList
        Range.prototype.getBoundingClientRect = () => new DOMRect()
        restore = () => {
            Element.prototype.scrollIntoView = scroll
            delete (Range.prototype as Partial<Range>).getClientRects
            delete (Range.prototype as Partial<Range>).getBoundingClientRect
        }
    })
    afterEach(() => restore())

    // The row inside a pane with its composer below, as the stream and thread draw it.
    function pane(onEdit = vi.fn()) {
        render(
            <section>
                <MessageRow message={mine} memberNames={memberNames} continuation={false} selfMemberId="sam" onEdit={onEdit} onReact={vi.fn()} />
                <div className="space-composer"><div id="pane-composer" contentEditable suppressContentEditableWarning tabIndex={0} /></div>
            </section>,
        )
        return onEdit
    }
    const openMore = () => {
        const more = screen.getByRole('button', { name: 'More' })
        more.focus()
        fireEvent.keyDown(more, { key: 'Enter' })
    }

    it('⋯ → Edit message leaves the focus in the editor, not on the ⋯ button', async () => {
        pane()
        const more = screen.getByRole('button', { name: 'More' })
        openMore()
        const item = await screen.findByRole('menuitem', { name: 'Edit message' })
        // In the app the menu's exit animation delays its focus hand-back past
        // the editor's autofocus, so any hand-back at all is the bug; jsdom has
        // no animation, so watch the button instead of the end state alone.
        const handedBack = vi.fn()
        more.addEventListener('focus', handedBack)
        fireEvent.click(item)
        await waitFor(() => expect(editing()).toBeTruthy())
        await new Promise((r) => setTimeout(r, 50))
        expect(handedBack).not.toHaveBeenCalled()
        expect(editing()).toBeTruthy()
    })

    it('right-click → Edit message does the same', async () => {
        pane()
        fireEvent.contextMenu(document.querySelector('[data-mid="message-1"]')!)
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit message' }))
        await waitFor(() => expect(editing()).toBeTruthy())
    })

    it('Esc cancels and hands the focus to the pane\'s composer', async () => {
        const onEdit = pane()
        openMore()
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit message' }))
        await waitFor(() => expect(editing()).toBeTruthy())
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        await waitFor(() => expect(inComposer()).toBe(true))
        expect(document.querySelector('.space-composer-edit')).toBeNull()
        expect(onEdit).not.toHaveBeenCalled()
    })

    it('Cancel and Save hand it to the composer too', async () => {
        pane()
        openMore()
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit message' }))
        await waitFor(() => expect(editing()).toBeTruthy())
        const cancel = screen.getByRole('button', { name: 'Cancel' })
        cancel.focus()
        fireEvent.click(cancel)
        await waitFor(() => expect(inComposer()).toBe(true))
        fireEvent.contextMenu(document.querySelector('[data-mid="message-1"]')!)
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit message' }))
        await waitFor(() => expect(editing()).toBeTruthy())
        const save = screen.getByRole('button', { name: 'Save' })
        save.focus()
        fireEvent.click(save)
        await waitFor(() => expect(inComposer()).toBe(true))
    })

    it('leaves the focus alone when the reader already put it somewhere else', async () => {
        pane()
        const elsewhere = document.createElement('input')
        document.body.appendChild(elsewhere)
        openMore()
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit message' }))
        await waitFor(() => expect(editing()).toBeTruthy())
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        elsewhere.focus()
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        expect(document.activeElement).toBe(elsewhere)
        elsewhere.remove()
    })
})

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
