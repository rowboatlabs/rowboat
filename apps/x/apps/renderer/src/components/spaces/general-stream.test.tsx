import { huddleWarmBody } from '@/lib/huddle-ask'
import { SpaceAccessContext } from '@/lib/spaces-access'
import { markStreamRead, markThreadRead } from '@/lib/spaces-read-state'
import { postInlineReply, postStreamMessage } from '@/lib/spaces-post'
import { setStreamView } from '@/lib/spaces-stream-view'
import { setAutoRouteMode } from '@/lib/spaces-auto-route'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import type { SpacePresence, StreamState } from '@/hooks/use-space-chat'
import { clearToasts, toastsShown } from '@/test/toast'

// The stream pane's side of load-around, with the store mocked and the window
// handed in as a prop: a jump to a row the window lacks asks the store for
// the page around it (resolving the offset first when the producer did not
// pass one), lands on the row once the window holds it, keeps the tail pin
// off while detached, pages forward from the bottom edge, and snaps back
// through the pill. jsdom has no layout, so the list's geometry is faked.

const composer = vi.hoisted(() => ({ onDraftChange: undefined as ((draft: string) => void) | undefined }))
const followUp = vi.hoisted(() => ({ byRoot: new Map<string, { id: string; displayName: string }>(), roots: [] as (string | undefined)[] }))
// The threads the reader unfollowed (2026-12-07): the stream draws none of them.
const unfollowedThreads = vi.hoisted(() => new Set<string>())
const unreadThreads = vi.hoisted(() => new Set<string>())
// The first-run page mints the group's link; not this test's concern.
vi.mock('@/components/spaces/empty-space-start', () => ({ EmptySpaceStart: ({ space }: { space: { name: string } }) => <h2>Welcome to #{space.name}</h2> }))
vi.mock('@/lib/spaces-my-threads', () => ({
    useMyThreads: () => ({ threads: [], loaded: true }), sessionsOf: () => [], useThreadListing: () => undefined, refreshMyThreads: vi.fn(), threadStatusLabel: () => '',
}))
vi.mock('@/components/spaces/composer', () => ({
    // The follow-up line rides on the composer since 2026-12-05.
    Composer: ({ onSend, onDraftChange, above }: { onSend: (body: string) => void; onDraftChange?: (draft: string) => void; above?: import('react').ReactNode }) => {
        composer.onDraftChange = onDraftChange
        return <>{above}<button onClick={() => onSend('on it')}>Send</button></>
    },
}))
vi.mock('@/hooks/use-follow-up-agent', () => ({
    useFollowUpAgent: (_org: string, _space: string, rootMessageId: string | undefined) => {
        followUp.roots.push(rootMessageId)
        return rootMessageId ? followUp.byRoot.get(rootMessageId) : undefined
    },
}))
vi.mock('@/lib/spaces-post', () => ({ agentOptionsPayload: () => ({}), postStreamMessage: vi.fn(), postInlineReply: vi.fn() }))
vi.mock('@/components/spaces/message-row', () => ({
    DayDivider: () => null,
    FloatingDay: () => null,
    CardDayLine: () => null,
    InlineCardHeader: ({ label, general, day, onClick }: { label: string; general: boolean; day: string; onClick?: () => void }) => (
        <div data-card-header={label} data-general={general || undefined} data-day={day}>
            {onClick && <button aria-label={`Open ${label}`} onClick={onClick} />}
        </div>
    ),
    MessageRow: ({ message, arriving, threadOpen, thread, inline, timeAside, continuation, onReplyInThread }: {
        message: { id: string; body: string }; arriving?: boolean; threadOpen?: boolean; thread?: unknown; inline?: boolean
        timeAside?: boolean; continuation?: boolean
        onReplyInThread?: (message: { id: string; body: string }) => void
    }) => (
        <div data-mid={message.id} data-arriving={arriving || undefined} data-thread-open={threadOpen || undefined}
            data-thread={thread ? 'yes' : undefined} data-inline={inline || undefined}
            data-time-aside={timeAside || undefined} data-continuation={continuation || undefined}>
            {message.body}
            {onReplyInThread && <button aria-label={`Reply to ${message.id}`} onClick={() => onReplyInThread(message)} />}
        </div>
    ),
    NewDivider: () => null,
    TypingIndicator: () => null,
}))
vi.mock('@/components/spaces/poll-dialog', () => ({ PollDialogHost: () => null }))
vi.mock('@/components/spaces/forward-dialog', () => ({ ForwardDialog: () => null }))
vi.mock('@/hooks/use-space-chat', () => ({
    STREAM_READ_KEY: 'stream',
    buildPendingMessage: vi.fn(),
    failPendingStreamMessage: vi.fn(),
    ingestStreamMessage: vi.fn(),
    jumpToLatest: vi.fn(async () => {}),
    loadNewerStreamMessages: vi.fn(async () => {}),
    loadOlderStreamMessages: vi.fn(async () => {}),
    loadStreamAround: vi.fn(async () => {}),
    prefetchThread: vi.fn(),
    removeStreamMessage: vi.fn(),
    resolvePendingStreamMessage: vi.fn(),
    updateStreamMessage: vi.fn(),
    usePresenceSender: () => ({ onType: vi.fn() }),
}))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceNames: () => new Map(), getSpaceFeed: () => ({ topics: [] }) }))
vi.mock('@/lib/spaces-compose', () => ({ subscribeComposeInsert: () => () => {} }))
vi.mock('@/lib/spaces-read-state', () => ({
    getSpaceReadState: () => null,
    useUnfollowedThreads: () => unfollowedThreads,
    getStreamReadOffset: () => 0,
    getThreadReadState: () => ({ lastReplyOffset: 9 }),
    isThreadUnread: (_org: string, _space: string, root: string) => unreadThreads.has(root),
    subscribeReadState: () => () => {},
    markStreamRead: vi.fn(),
    markThreadRead: vi.fn(),
}))
vi.mock('@/lib/spaces-saved', () => ({ toggleSaved: vi.fn(), useSaved: () => [] }))
vi.mock('@/lib/spaces-rowboat', () => ({ maybeInvokeRowboat: vi.fn() }))
vi.mock('@/lib/spaces-response-chat', () => ({ openResponseChat: vi.fn() }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/analytics', () => ({
    spacesInviteLinkCopied: vi.fn(),
    spacesMessagePosted: vi.fn(),
    spacesReactionToggled: vi.fn(),
    spacesMessageDeleted: vi.fn(),
}))

import { GeneralStream } from './general-stream'
import { jumpToLatest, loadNewerStreamMessages, loadStreamAround } from '@/hooks/use-space-chat'
import { requestJump } from '@/lib/spaces-jump'

// scrollToMessage scrolls the row into view and flashes it — neither exists in jsdom.
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView
;(Element.prototype as unknown as { animate: unknown }).animate = vi.fn()

const msg = (offset: number): spaces.Message =>
    ({
        id: `m${offset}`, body: `body ${offset}`, offset, spaceId: 'space',
        author: { memberId: 'alex', actingMode: 'direct' }, postedAt: '2026-09-14T09:00:00Z', replyCount: 0,
    }) as spaces.Message
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i))
const streamOf = (messages: spaces.Message[], patch: Partial<StreamState> = {}): StreamState => ({
    messages, topicsByRoot: new Map(), threadRoots: new Map(), events: [], hasMore: false, loadingOlder: false, hasMoreAfter: false, newerSince: 0, ready: true, ...patch,
})
const org = { id: 'org', memberId: 'me', address: 'org.example', name: 'Org', spaces: [], directs: [], directLabels: {} } as unknown as OrgWithSpaces
const space = { id: 'space', name: 'Space', createdAt: '2026-09-01T00:00:00Z', kind: 'shared' } as spaces.Space
const presence: SpacePresence = { here: [], typing: new Map(), working: new Map() }

/** The list's geometry: a content height and a viewport; scrollTop clamps like a browser's. */
function fakeScrollBox(el: HTMLElement, box: { scrollHeight: number; clientHeight: number }) {
    let top = 0
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => box.scrollHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box.clientHeight })
    Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: (v: number) => {
            top = Math.max(0, Math.min(v, box.scrollHeight - box.clientHeight))
        },
    })
}

const resizeCallbacks: Array<() => void> = []
const getMessage = vi.fn(async () => ({ message: msg(50) }))
beforeEach(() => {
    resizeCallbacks.length = 0
    scrollIntoView.mockClear()
    getMessage.mockClear()
    clearToasts()
    vi.mocked(loadStreamAround).mockClear()
    vi.mocked(loadNewerStreamMessages).mockClear()
    vi.mocked(jumpToLatest).mockClear()
    vi.stubGlobal('ResizeObserver', class {
        constructor(cb: () => void) {
            resizeCallbacks.push(cb)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
    })
    Object.defineProperty(window, 'ipc', {
        configurable: true,
        value: {
            invoke: vi.fn(async (channel: string) => {
                if (channel === 'spaces:getMessage') return getMessage()
                return {}
            }),
        },
    })
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    setStreamView('org', 'space', 'threads')
})

function mount(stream: StreamState) {
    const utils = render(<GeneralStream org={org} space={space} stream={stream} presence={presence} memberNames={new Map()} onOpenThread={vi.fn()} />)
    const list = document.querySelector<HTMLElement>('.spaces-message-list')!
    const box = { scrollHeight: 1000, clientHeight: 300 }
    fakeScrollBox(list, box)
    return {
        list,
        box,
        rerender: (next: StreamState) =>
            utils.rerender(<GeneralStream org={org} space={space} stream={next} presence={presence} memberNames={new Map()} onOpenThread={vi.fn()} />),
    }
}
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-mid="${id}"]`)
const jump = (messageId: string, offset?: number) =>
    act(async () => {
        requestJump({ topicId: 'stream', messageId, ...(offset !== undefined ? { offset } : {}) })
    })

describe('GeneralStream jump to a row outside the window', () => {
    it('resolves the offset with one lookup and loads around it; lands once the window holds the row', async () => {
        const head = streamOf(range(91, 100))
        const { list, box, rerender } = mount(head)
        await screen.findByText('body 100')
        // The store swaps the window for the page around the row before its promise settles.
        vi.mocked(loadStreamAround).mockImplementationOnce(async () => rerender(streamOf(range(45, 55), { hasMore: true, hasMoreAfter: true })))
        await jump('m50')
        expect(getMessage).toHaveBeenCalledTimes(1)
        expect(loadStreamAround).toHaveBeenCalledWith('org', 'space', 50)
        await screen.findByText('body 50')
        expect(scrollIntoView.mock.instances).toContain(rowOf('m50'))
        expect(screen.getByText('Jump to latest')).toBeTruthy()
        // The tail pin is off: growth leaves the landing spot alone.
        list.scrollTop = 100
        fireEvent.scroll(list)
        box.scrollHeight += 400
        act(() => {
            for (const cb of resizeCallbacks) cb()
        })
        expect(list.scrollTop).toBe(100)
        // What arrived at the tail since shows on the pill; a resync makes it unknown.
        rerender(streamOf(range(45, 55), { hasMore: true, hasMoreAfter: true, newerSince: 3 }))
        expect(screen.getByText('Jump to latest · 3 new')).toBeTruthy()
        rerender(streamOf(range(45, 55), { hasMore: true, hasMoreAfter: true, newerSince: null }))
        expect(screen.getByText('Jump to latest')).toBeTruthy()
        // The bottom edge pages forward.
        list.scrollTop = box.scrollHeight - box.clientHeight
        fireEvent.scroll(list)
        expect(loadNewerStreamMessages).toHaveBeenCalledWith('org', 'space')
        // The pill snaps back to the tail.
        fireEvent.click(screen.getByText('Jump to latest'))
        await act(async () => {})
        expect(jumpToLatest).toHaveBeenCalledWith('org', 'space')
        rerender(head)
        expect(screen.queryByText('Jump to latest')).toBeNull()
        expect(screen.getByText('body 100')).toBeTruthy()
    })

    it('uses the offset the producer passed — no lookup', async () => {
        mount(streamOf(range(91, 100)))
        await screen.findByText('body 100')
        await jump('m50', 50)
        expect(getMessage).not.toHaveBeenCalled()
        expect(loadStreamAround).toHaveBeenCalledWith('org', 'space', 50)
    })

    it('a row already in the window lands without asking the store', async () => {
        mount(streamOf(range(91, 100)))
        await screen.findByText('body 100')
        await jump('m95')
        expect(scrollIntoView.mock.instances).toContain(rowOf('m95'))
        expect(getMessage).not.toHaveBeenCalled()
        expect(loadStreamAround).not.toHaveBeenCalled()
    })

    it('a jump to a message that is gone toasts once and stops', async () => {
        getMessage.mockRejectedValueOnce(new Error('no such message'))
        const { rerender } = mount(streamOf(range(91, 100)))
        await screen.findByText('body 100')
        await jump('m-gone')
        expect(toastsShown()).toHaveLength(1)
        expect(toastsShown()[0]?.message).toBe('That message is no longer here')
        expect(loadStreamAround).not.toHaveBeenCalled()
        // Nothing keeps trying as the window changes.
        rerender(streamOf(range(90, 100)))
        await act(async () => {})
        expect(getMessage).toHaveBeenCalledTimes(1)
    })
})


it('renders preview content and an explicit Join action without marking it read', () => {
    vi.mocked(markStreamRead).mockClear()
    const join = vi.fn()
    render(<SpaceAccessContext.Provider value={{ member: false, writable: false, archived: false, join, joining: false }}>
        <GeneralStream org={org} space={space} stream={streamOf([msg(1)])} presence={presence} memberNames={new Map()}
            onOpenThread={vi.fn()} />
    </SpaceAccessContext.Provider>)
    expect(screen.getByText('body 1')).toBeInTheDocument()
    expect(vi.mocked(markStreamRead)).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Join space' }))
    expect(join).toHaveBeenCalledTimes(1)
})

// Its "Ready." is hidden, so a count left by one could never be opened and cleared (2026-12-20).
it('reads a huddle thread that holds only the agent’s "Ready.", and no other', () => {
    const started = (id: string, replyCount: number) => ({ ...msg(1), id, body: huddleWarmBody({ id: 'mimi', name: 'mimi' }), author: { memberId: 'me', actingMode: 'direct' }, replyCount, replyAuthors: ['mimi'] }) as spaces.Message
    for (const id of ['quiet', 'answered', 'plain']) unreadThreads.add(id)
    vi.mocked(markThreadRead).mockClear()
    mount(streamOf([started('quiet', 1), started('answered', 3), { ...msg(2), id: 'plain', replyCount: 1, replyAuthors: ['mimi'] } as spaces.Message]))
    expect(vi.mocked(markThreadRead).mock.calls).toEqual([['org', 'space', 'quiet', 9]])
    unreadThreads.clear()
})

describe('GeneralStream join lines (2026-09-29)', () => {
    const names = new Map([['alex', 'Alex'], ['sam', 'Sam'], ['kim', 'Kim']])
    const joined = (offset: number, memberId: string, by?: string): spaces.StreamEvent => ({
        offset,
        at: '2026-09-14T09:00:00Z',
        event: {
            type: 'membership',
            action: 'joined',
            membership: { spaceId: 'space', memberId, joinedAt: '2026-09-14T09:00:00Z' },
            ...(by ? { by: { memberId: by, actingMode: 'direct' as const } } : {}),
        },
    })
    const show = (stream: StreamState, where: spaces.Space = space) =>
        render(<GeneralStream org={org} space={where} stream={stream} presence={presence} memberNames={names} onOpenThread={vi.fn()} />)
    const drawn = () => [...document.querySelectorAll('[data-mid], .spaces-membership-line')].map((el) => el.textContent)

    it('draws each line before the first message after it, and the newest after the last', async () => {
        show(streamOf([msg(2), msg(5)], { events: [joined(1, 'alex'), joined(3, 'sam', 'alex'), joined(7, 'kim')] }))
        await screen.findByText('body 5')
        expect(drawn()).toEqual(['Alex joined', 'body 2', 'Alex added Sam', 'body 5', 'Kim joined'])
    })

    it('keeps the empty-space copy when only lines exist, and draws none in a DM', async () => {
        show(streamOf([], { events: [joined(1, 'alex')] }))
        // A group with no messages opens on its first-run page (2026-11-09).
        expect(screen.getByRole('heading', { name: /Welcome to #/ })).toBeTruthy()
        expect(drawn()).toEqual(['Alex joined'])
        cleanup()
        show(streamOf([msg(2)], { events: [joined(1, 'alex')] }), { ...space, kind: 'direct', participants: ['me', 'alex'] } as spaces.Space)
        await screen.findByText('body 2')
        expect(drawn()).toEqual(['body 2'])
    })
})

describe('GeneralStream live arrivals (spaces redesign 2026-10-21)', () => {
    const arriving = () => [...document.querySelectorAll('[data-arriving]')].map((el) => el.getAttribute('data-mid'))

    it('rises in only rows that land live at the tail — not the first paint, an older page, or a catch-up burst', async () => {
        const { rerender } = mount(streamOf(range(10, 12)))
        await screen.findByText('body 12')
        expect(arriving()).toEqual([])
        rerender(streamOf(range(10, 13)))
        expect(arriving()).toEqual(['m13'])
        // An older page prepends below the newest offset seen: no entrance.
        rerender(streamOf(range(5, 13)))
        expect(arriving()).toEqual(['m13'])
        // A burst bigger than live traffic is a resync.
        rerender(streamOf(range(5, 20)))
        expect(arriving()).toEqual(['m13'])
    })

    it('skips the confirm of the viewer\'s own send (its pending echo already rose in)', async () => {
        const { rerender } = mount(streamOf(range(1, 2)))
        await screen.findByText('body 2')
        const pending = { ...msg(999), id: 'pending-1', author: { memberId: 'me', actingMode: 'direct' }, pending: true } as spaces.Message
        rerender(streamOf([...range(1, 2), pending]))
        expect(arriving()).toEqual(['pending-1'])
        const confirmed = { ...msg(3), author: { memberId: 'me', actingMode: 'direct' } } as spaces.Message
        rerender(streamOf([...range(1, 2), confirmed]))
        expect(arriving()).toEqual([])
    })

    it('marks the root whose thread is open', async () => {
        render(<GeneralStream org={org} space={space} stream={streamOf([{ ...msg(1), replyCount: 2 } as spaces.Message, msg(2)])} presence={presence}
            memberNames={new Map()} onOpenThread={vi.fn()} openThreadId="m1" />)
        await screen.findByText('body 2')
        expect([...document.querySelectorAll('[data-thread-open]')].map((el) => el.getAttribute('data-mid'))).toEqual(['m1'])
    })
})

/** The inline view's reply target: the card header the box wears (2026-12-05). */
const replyBar = () => document.querySelector('.spaces-reply-header')

describe('inline view (2026-10-25)', () => {
    const root = { ...msg(1), id: 'root', body: 'Fix the login bug\nmore', replyCount: 2 } as spaces.Message
    const reply = (offset: number, rootId: string, author = 'alex') =>
        ({ ...msg(offset), id: `r${offset}`, threadRoot: rootId, author: { memberId: author, actingMode: 'direct' } }) as spaces.Message
    const renderInline = (messages: spaces.Message[], patch: Partial<StreamState> = {}, onOpenThread = vi.fn()) =>
        render(<SpaceAccessContext.Provider value={{ member: true, writable: true, join: () => {}, joining: false } as never}>
            <GeneralStream org={org} space={space} stream={streamOf(messages, patch)} presence={presence} memberNames={new Map()} onOpenThread={onOpenThread} />
        </SpaceAccessContext.Provider>)

    beforeEach(() => {
        setStreamView('org', 'space', 'inline')
        vi.mocked(markThreadRead).mockClear()
        vi.mocked(postInlineReply).mockClear()
        vi.mocked(postStreamMessage).mockClear()
    })

    it('puts each run of a conversation in a card headed with what it is, and shows no thread chips (2026-12-05)', async () => {
        const old = { ...msg(2), id: 'old', body: 'unused' } as spaces.Message
        renderInline([root, msg(3), msg(4), reply(5, 'root'), reply(6, 'root'), reply(7, 'old-root')], { threadRoots: new Map([['old-root', { ...old, id: 'old-root', body: 'Session: write the notes', session: { title: 'Release notes' } }]]) })
        await screen.findByText('body 7')
        const cards = [...document.querySelectorAll('.spaces-inline-card')].map((card) => ({
            header: card.querySelector('[data-card-header]')!.getAttribute('data-card-header'),
            general: card.querySelector('[data-general]') !== null,
            ids: [...card.querySelectorAll('[data-mid]')].map((row) => row.getAttribute('data-mid')),
        }))
        // A root with replies heads its own card; plain messages share the space's general card.
        expect(cards).toEqual([
            { header: 'Fix the login bug', general: false, ids: ['root'] },
            { header: space.name, general: true, ids: ['m3', 'm4'] },
            { header: 'Fix the login bug', general: false, ids: ['r5', 'r6'] },
            // A session is headed by its title, not its first line (2026-12-08).
            { header: 'Release notes', general: false, ids: ['r7'] },
        ])
        const attr = (id: string, name: string) => document.querySelector(`[data-mid="${id}"]`)?.getAttribute(name)
        // The root has two replies, but inline there is no thread to open: no chip, and Reply is plain Reply.
        expect(attr('root', 'data-thread')).toBeNull()
        expect(attr('root', 'data-inline')).toBe('true')
        expect(attr('root', 'data-time-aside')).toBe('true')
        // Same author, same conversation, a minute apart: one run inside the card.
        expect(attr('r6', 'data-continuation')).toBe('true')
        expect(attr('r7', 'data-continuation')).toBeNull()
        // Every thread card's header opens its thread; the space's card has no thread.
        expect(screen.getAllByRole('button', { name: 'Open Fix the login bug' })).toHaveLength(2)
        expect(screen.queryByRole('button', { name: `Open ${space.name}` })).toBeNull()
        // A Reply that is always there, on each thread's latest card only; the space's card has none.
        const cardEls = [...document.querySelectorAll('.spaces-inline-card')]
        expect(cardEls.map((card) => card.querySelector('.spaces-inline-card-foot button') !== null)).toEqual([false, false, true, true])
        fireEvent.click(cardEls[3]!.querySelector('.spaces-inline-card-foot button')!)
        expect(replyBar()).toHaveTextContent('Replying to Release notes')
    })

    it('marks the thread the box replies in and drops its own Reply (2026-12-07)', async () => {
        renderInline([root, msg(3), reply(4, 'root'), reply(5, 'other')], { threadRoots: new Map([['other', { ...msg(2), id: 'other', body: 'Other thread' } as spaces.Message]]) })
        await screen.findByText('body 5')
        const cardOf = (id: string) => document.querySelector(`[data-mid="${id}"]`)!.closest('.spaces-inline-card')!
        expect(cardOf('r4').querySelector('.spaces-inline-card-foot button')).not.toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Reply to r4' }))
        expect(cardOf('r4')).toHaveAttribute('data-replying')
        expect(cardOf('r4').querySelector('.spaces-inline-card-foot')).toBeNull()
        // Another thread keeps its Reply and its plain band.
        expect(cardOf('r5')).not.toHaveAttribute('data-replying')
        expect(cardOf('r5').querySelector('.spaces-inline-card-foot button')).not.toBeNull()
    })

    it('draws no thread the reader unfollowed, root or replies (2026-12-07)', async () => {
        unfollowedThreads.add('root')
        try {
            renderInline([root, msg(3), reply(4, 'root'), reply(5, 'other')], { threadRoots: new Map([['other', { ...msg(2), id: 'other', body: 'Other thread' } as spaces.Message]]) })
            await screen.findByText('body 5')
            expect(document.querySelector('[data-mid="root"]')).toBeNull()
            expect(document.querySelector('[data-mid="r4"]')).toBeNull()
            expect(document.querySelector('[data-mid="m3"]')).not.toBeNull()
        } finally {
            unfollowedThreads.clear()
        }
    })

    it('reads each thread up to its newest reply on screen', async () => {
        renderInline([root, reply(4, 'root'), reply(5, 'root'), reply(6, 'other')])
        await screen.findByText('body 6')
        expect(vi.mocked(markThreadRead).mock.calls.map((c) => [c[2], c[3]]).sort()).toEqual([['other', 6], ['root', 5]])
    })

    it('replies from a box that wears the conversation\'s header, stays there after a send, and Cancel drops it', async () => {
        const onOpenThread = vi.fn()
        renderInline([root, reply(4, 'root')], {}, onOpenThread)
        fireEvent.click(await screen.findByRole('button', { name: 'Reply to r4' }))
        expect(onOpenThread).not.toHaveBeenCalled()
        expect(replyBar()).toHaveTextContent('Replying to Fix the login bug')
        fireEvent.click(screen.getByRole('button', { name: 'Send' }))
        await vi.waitFor(() => expect(postInlineReply).toHaveBeenCalledTimes(1))
        expect(vi.mocked(postInlineReply).mock.calls[0]![2]).toEqual({ rootMessageId: 'root', label: 'Fix the login bug' })
        // Sticky (2026-12-05): the box stays in the conversation after a send, until ×.
        expect(replyBar()).toHaveTextContent('Replying to Fix the login bug')
        fireEvent.click(screen.getByRole('button', { name: 'Send' }))
        await vi.waitFor(() => expect(postInlineReply).toHaveBeenCalledTimes(2))
        fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }))
        expect(replyBar()).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Send' }))
        await vi.waitFor(() => expect(postStreamMessage).toHaveBeenCalledTimes(1))
        expect(postInlineReply).toHaveBeenCalledTimes(2)
    })

    it('names the agent the reply goes to, and its × sends one reply to people only (Harbor spec §8, 2026-10-29)', async () => {
        followUp.byRoot.set('root', { id: 'hermes', displayName: 'Hermes' })
        try {
            renderInline([root, reply(4, 'root'), msg(5)])
            fireEvent.click(await screen.findByRole('button', { name: 'Reply to r4' }))
            expect(followUp.roots).toContain('root')
            expect(screen.getByRole('status')).toHaveTextContent('to Hermes')
            // A mention decides who it goes to: the agent part hides.
            act(() => composer.onDraftChange!('[@Alex](#member:alex) can you?'))
            expect(screen.queryByRole('status')).toBeNull()
            act(() => composer.onDraftChange!('plain'))
            fireEvent.click(screen.getByRole('button', { name: 'Send to people only, not Hermes' }))
            expect(screen.getByRole('status')).toHaveTextContent('To people only')
            fireEvent.click(screen.getByRole('button', { name: 'Send' }))
            await vi.waitFor(() => expect(postInlineReply).toHaveBeenCalledTimes(1))
            expect(vi.mocked(postInlineReply).mock.calls[0]![5]).toBe(true)
            // The × held for that reply only.
            fireEvent.click(screen.getByRole('button', { name: 'Reply to r4' }))
            expect(screen.getByRole('status')).toHaveTextContent('to Hermes')
            fireEvent.click(screen.getByRole('button', { name: 'Send' }))
            await vi.waitFor(() => expect(postInlineReply).toHaveBeenCalledTimes(2))
            expect(vi.mocked(postInlineReply).mock.calls[1]![5]).toBe(false)
        } finally {
            followUp.byRoot.clear()
        }
    })

    describe('implicit reply to the agent thread at the bottom (2026-10-29)', () => {
        const wrap = (messages: spaces.Message[], patch: Partial<StreamState> = {}) => (
            <SpaceAccessContext.Provider value={{ member: true, writable: true, join: () => {}, joining: false } as never}>
                <GeneralStream org={org} space={space} stream={streamOf(messages, patch)} presence={presence} memberNames={new Map()} onOpenThread={vi.fn()} />
            </SpaceAccessContext.Provider>
        )
        const bar = () => replyBar()
        beforeEach(() => followUp.byRoot.set('root', { id: 'hermes', displayName: 'Hermes' }))
        afterEach(() => followUp.byRoot.clear())

        it('replies to it without a click', async () => {
            render(wrap([root, reply(4, 'root', 'hermes')]))
            await screen.findByText('body 4')
            expect(bar()).toHaveTextContent('Replying to Fix the login bug')
            expect(screen.getByRole('status')).toHaveTextContent('to Hermes')
            fireEvent.click(screen.getByRole('button', { name: 'Send' }))
            await vi.waitFor(() => expect(postInlineReply).toHaveBeenCalledTimes(1))
            expect(vi.mocked(postInlineReply).mock.calls[0]![2]).toEqual({ rootMessageId: 'root', label: 'Fix the login bug' })
            expect(postStreamMessage).not.toHaveBeenCalled()
        })

        it('is not offered for a thread without the person\'s agent, or off the tail', async () => {
            const { rerender } = render(wrap([root, reply(4, 'other')]))
            await screen.findByText('body 4')
            expect(bar()).toBeNull()
            rerender(wrap([root, reply(4, 'root', 'hermes')], { hasMoreAfter: true }))
            expect(bar()).toBeNull()
        })

        it('"New message instead" posts to the stream, until a newer message lands at the bottom', async () => {
            const { rerender } = render(wrap([root, reply(4, 'root', 'hermes')]))
            await screen.findByText('body 4')
            fireEvent.click(screen.getByRole('button', { name: 'New message instead' }))
            expect(bar()).toBeNull()
            fireEvent.click(screen.getByRole('button', { name: 'Send' }))
            await vi.waitFor(() => expect(postStreamMessage).toHaveBeenCalledTimes(1))
            expect(postInlineReply).not.toHaveBeenCalled()
            rerender(wrap([root, reply(4, 'root', 'hermes'), reply(5, 'root', 'hermes')]))
            expect(bar()).toHaveTextContent('Replying to Fix the login bug')
        })

        it('locks the target while typing, and frees it when the box empties', async () => {
            const { rerender } = render(wrap([root, reply(4, 'root', 'hermes')]))
            await screen.findByText('body 4')
            act(() => composer.onDraftChange!('so about that'))
            // Someone posts something unrelated mid-sentence: the reply stays put.
            rerender(wrap([root, reply(4, 'root', 'hermes'), msg(6)]))
            expect(bar()).toHaveTextContent('Replying to Fix the login bug')
            act(() => composer.onDraftChange!(''))
            expect(bar()).toBeNull()
        })
    })

    it('clicking a card header opens the thread beside the stream and leaves the box out of it (2026-12-05)', async () => {
        const onOpenThread = vi.fn()
        renderInline([root, msg(3), reply(4, 'root')], {}, onOpenThread)
        fireEvent.click(await screen.findByRole('button', { name: 'Reply to r4' }))
        expect(replyBar()).toHaveTextContent('Replying to Fix the login bug')
        fireEvent.click(screen.getAllByRole('button', { name: 'Open Fix the login bug' })[1]!)
        expect(onOpenThread).toHaveBeenCalledWith('root')
        expect(replyBar()).not.toBeInTheDocument()
    })

    it('with replies in threads, the chips stay and Reply opens the thread', async () => {
        setStreamView('org', 'space', 'threads')
        const onOpenThread = vi.fn()
        renderInline([root], {}, onOpenThread)
        fireEvent.click(await screen.findByRole('button', { name: 'Reply to root' }))
        expect(onOpenThread).toHaveBeenCalledWith('root')
        expect(document.querySelector('[data-mid="root"]')?.getAttribute('data-thread')).toBe('yes')
        expect(replyBar()).not.toBeInTheDocument()
    })

    it('another space\'s choice does not reach this one', async () => {
        setStreamView('org', 'space', 'threads')
        setStreamView('org', 'elsewhere', 'inline')
        renderInline([root, reply(4, 'root')])
        await screen.findByText('body 4')
        expect(document.querySelector('[data-mid="root"]')?.getAttribute('data-thread')).toBe('yes')
        setStreamView('org', 'elsewhere', 'threads')
    })
})

describe('GeneralStream Auto tags', () => {
    it('never offers someone else’s personal agent to tag, and still offers your own (2026-10-30)', async () => {
        const roster = [
            { id: 'harsh', displayName: 'Harsh', role: 'member', kind: 'human' },
            { id: 'theirs', displayName: 'Their Claude', role: 'member', kind: 'agent', personal: true, ownerId: 'harsh' },
            { id: 'mine', displayName: 'My Claude', role: 'member', kind: 'agent', personal: true, ownerId: 'me' },
        ]
        const invoke = vi.fn<(channel: string, args?: unknown) => Promise<unknown>>(async (channel) => {
            if (channel === 'typesafe:isConfigured') return { configured: true }
            if (channel === 'spaces:listMembers') return { members: roster }
            if (channel === 'spaces:autoRoute') return { destination: 'stream', reason: 'new_subject' }
            return {}
        })
        Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
        setAutoRouteMode('preview')
        window.dispatchEvent(new Event('focus'))
        const tagSpace = { ...space, id: 'space-tags' }
        const names = new Map(roster.map((m) => [m.id, m.displayName]))
        render(<GeneralStream org={org} space={tagSpace} stream={streamOf(range(1, 3))} presence={presence} memberNames={names} onOpenThread={vi.fn()} />)
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:listMembers', expect.objectContaining({ spaceId: 'space-tags' })))
        await act(async () => {})
        fireEvent.click(screen.getByRole('button', { name: 'Send' }))
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:autoRoute', expect.anything()))
        const request = invoke.mock.calls.find(([channel]) => channel === 'spaces:autoRoute')![1] as { members: { id: string }[] }
        expect(request.members.map((m) => m.id)).toEqual(['harsh', 'mine'])
        setAutoRouteMode('off')
    })
})
