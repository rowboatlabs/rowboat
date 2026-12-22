import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import type { SpacePresence } from '@/hooks/use-space-chat'
import { clearToasts, toastsShown } from '@/test/toast'

// The pane's scroll contract, with everything around the list stubbed: it
// opens on the newest replies, stays pinned there while bodies keep
// growing, lets go once the reader scrolls up, and puts the spot back after
// a hide/show — and a jump to a reply the newest page lacks lands on it in
// a detached window (load-around). jsdom has no layout, so the list's
// geometry is faked.

// The composer is stubbed; its props are kept so a test can send through it.
const follow = vi.hoisted(() => ({
    composer: null as null | { onSend: (body: string) => Promise<unknown>; onDraftChange?: (draft: string) => void; onEscape?: () => boolean; above?: ReactNode; threadRootId?: string },
    members: [] as unknown[],
    invocations: new Map<string, unknown[]>(),
}))
vi.mock('@/lib/spaces-my-threads', () => ({
    useMyThreads: () => ({ threads: [], loaded: true }), sessionsOf: () => [], useThreadListing: () => undefined, refreshMyThreads: vi.fn(), threadStatusLabel: () => '',
}))
vi.mock('@/components/spaces/composer', () => ({
    // The follow-up line rides on the composer since 2026-12-05.
    Composer: (props: typeof follow.composer) => {
        follow.composer = props
        return props?.above ?? null
    },
}))
vi.mock('@/hooks/use-space-members', () => ({ useSpaceMembers: () => follow.members }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn(), useSpaceInvocations: () => follow.invocations }))
vi.mock('@/components/spaces/message-row', () => ({
    MessageRow: ({ message, onCopyLink, onReact }: { message: spaces.Message; onCopyLink?: (message: spaces.Message) => void; onReact?: (message: spaces.Message, emoji: string) => void }) => (
        <div data-mid={message.id}>
            {message.body}
            {onCopyLink && <button onClick={() => onCopyLink(message)}>Copy link to {message.id}</button>}
            {onReact && <button onClick={() => onReact(message, '👍')}>React to {message.id}</button>}
            {(message.reactions ?? []).map((g) => <span key={g.emoji}>{g.emoji} on {message.id}</span>)}
        </div>
    ),
    NewDivider: () => null,
    TypingIndicator: () => null,
}))
vi.mock('@/components/spaces/artifacts', () => ({ ArtifactsSummary: () => null }))
vi.mock('@/components/spaces/atoms', () => ({
    AgentMark: () => null,
    MemberAvatar: () => <span />,
    MemberProfilePopover: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock('@/components/spaces/member-text', () => ({
    MemberName: ({ id }: { id: string }) => <span>{id}</span>,
    MemberText: ({ text }: { text: string }) => <span>{text}</span>,
}))
vi.mock('@/components/spaces/space-markdown', () => ({ SpaceMarkdown: ({ body }: { body: string }) => <p>{body}</p> }))
vi.mock('@/components/spaces/poll-dialog', () => ({ PollDialogHost: () => null }))
vi.mock('@/components/spaces/forward-dialog', () => ({ ForwardDialog: () => null }))
vi.mock('@/components/spaces/attach-document-dialog', () => ({ AttachDocumentDialog: () => null }))
vi.mock('@/hooks/use-space-chat', () => ({
    buildPendingMessage: vi.fn((spaceId: string, memberId: string, body: string, threadRoot: string) => ({
        id: `pending-${body}`, spaceId, body, threadRoot, offset: 1e9, pending: true,
        author: { memberId, actingMode: 'direct' }, postedAt: '2026-10-27T09:00:00Z', replyCount: 0,
    })),
    getThreadSnapshot: () => null,
    ingestTopic: vi.fn(),
    putThreadSnapshot: vi.fn(),
    removeTopicByRoot: vi.fn(),
    updateStreamMessage: vi.fn(),
    usePresenceSender: () => ({ onType: vi.fn() }),
}))
vi.mock('@/hooks/use-topic-agent-permission', () => ({ useTopicAgentPermissionWait: () => [] }))
vi.mock('@/lib/spaces-agent-activity', () => ({ useSpaceAgentActivity: () => new Map() }))
vi.mock('@/lib/spaces-read-state', () => ({
    getSpaceReadState: () => undefined,
    loadUnread: async () => {},
    dropSpaceReadState: vi.fn(),
    getThreadReadState: () => null,
    getThreadFollowState: () => 'followed',
    noteThreadFollowState: vi.fn(),
    markThreadRead: vi.fn(),
    noteThread: vi.fn(),
    useReadStateVersion: () => 0,
}))
vi.mock('@/lib/spaces-saved', () => ({ toggleSaved: vi.fn(), useSaved: () => [] }))
vi.mock('@/lib/spaces-rowboat', () => ({ maybeInvokeRowboat: vi.fn() }))
vi.mock('@/lib/spaces-response-chat', () => ({ openResponseChat: vi.fn() }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
const live = vi.hoisted(() => ({ listeners: new Set<(event: unknown) => void>() }))
vi.mock('@/lib/spaces-feed', () => ({
    subscribeSpacesFeed: (listener: (event: unknown) => void) => {
        live.listeners.add(listener)
        return () => live.listeners.delete(listener)
    },
}))
/** One durable event in the thread's space, as the live bus delivers it. */
function emitLive(event: unknown, offset = 99) {
    for (const l of live.listeners) l({ orgId: org.id, frame: { kind: 'event', spaceId: space.id, offset, at: '2026-12-08T00:00:00.000Z', event } })
}
vi.mock('@/lib/analytics', () => ({
    spacesInviteLinkCopied: vi.fn(),
    spacesMessagePosted: vi.fn(),
    spacesFoldRequested: vi.fn(),
    spacesReactionToggled: vi.fn(),
    spacesMessageDeleted: vi.fn(),
    spacesTopicStarted: vi.fn(),
}))

import { huddleWarmBody } from '@/lib/huddle-ask'
import { ThreadPane } from './thread-pane'
import { requestJump } from '@/lib/spaces-jump'
import { toast } from '@/components/kit/toast'

// scrollToMessage scrolls the row into view and flashes it — neither exists in jsdom.
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView
;(Element.prototype as unknown as { animate: unknown }).animate = vi.fn()

const message = (id: string, body: string, offset: number, threadRoot?: string) =>
    ({
        id, body, offset, spaceId: 'space', ...(threadRoot ? { threadRoot } : {}),
        author: { memberId: 'alex', actingMode: 'direct' }, postedAt: '2026-09-09T09:00:00Z', replyCount: 0,
    }) as spaces.Message

const root = message('root', 'the root', 1)
const replies = [message('r1', 'reply 1', 20, 'root'), message('r2', 'reply 2', 21, 'root')]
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
beforeEach(() => {
    resizeCallbacks.length = 0
    scrollIntoView.mockClear()
    clearToasts()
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
                if (channel === 'spaces:listThread') return { root, topic: null, messages: replies, hasMore: false, following: false, readOffset: null }
                if (channel === 'spaces:topicSession') return { sessionId: null }
                return {}
            }),
        },
    })
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

function mount(visible = true, extra: { taskId?: string; showBack?: boolean; rootFromStream?: spaces.Message; onShowInChannel?: () => void; onBack?: () => void } = {}) {
    const props = {
        org, space, rootMessageId: 'root', rootFromStream: root, topicFromStream: undefined, changeSets: [], entries: [], presence,
        members: [], memberNames: new Map([['alex', 'Alex']]), showBack: true, onBack: vi.fn(), onOpenFile: vi.fn(),
        onOpenFiles: vi.fn(), ...extra,
    }
    const utils = render(<ThreadPane {...props} visible={visible} />)
    const list = document.querySelector<HTMLElement>('.spaces-message-list')!
    const box = { scrollHeight: 1000, clientHeight: 300 }
    fakeScrollBox(list, box)
    return {
        ...utils,
        list,
        box,
        rerender: (next: { visible?: boolean }) =>
            utils.rerender(<ThreadPane {...props} visible={next.visible ?? visible} />),
    }
}

/** The list grows (an image loaded, a code block highlighted) and the observer reports it. */
function grow(box: { scrollHeight: number }, by: number) {
    box.scrollHeight += by
    act(() => {
        for (const cb of resizeCallbacks) cb()
    })
}

// An agent's "Ready." to a huddle starting is nothing to read, and isn't counted (2026-12-20).
it('leaves out the reply to a huddle’s wake-up, and keeps the rest', async () => {
    const woke = { ...root, body: huddleWarmBody({ id: 'A1', name: 'mimi' }), replyCount: 2 } as spaces.Message
    const from = (m: spaces.Message) => ({ ...m, author: { memberId: 'A1', actingMode: 'direct' } }) as spaces.Message
    const said = [from(message('ready', 'Ready.', 20, 'root')), from(message('answer', 'It is in pane.tsx.', 21, 'root'))]
    ;(window as unknown as { ipc: { invoke: unknown } }).ipc.invoke = vi.fn(async (channel: string) =>
        channel === 'spaces:listThread' ? { root: woke, topic: null, messages: said, hasMore: false, following: false, readOffset: null } : channel === 'spaces:topicSession' ? { sessionId: null } : {})
    mount(true, { rootFromStream: woke })
    expect(await screen.findByText(/It is in pane.tsx/)).toBeInTheDocument()
    expect(screen.queryByText('Ready.')).toBeNull()
    expect(screen.getByText('1 reply')).toBeInTheDocument()
})

it('wires a copy action for each reply that links to the reply, not its thread root', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Copy link to r2' }))
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://org.example/s/space/m/r2'))
        expect(toast.success).toHaveBeenCalledWith('Link copied')
    } finally {
        if (previous) Object.defineProperty(navigator, 'clipboard', previous)
        else Reflect.deleteProperty(navigator, 'clipboard')
    }
})

it('offers "Show in channel" only when the parent can show it (2026-12-17)', async () => {
    const onShowInChannel = vi.fn()
    const openMenu = async () => {
        const trigger = await screen.findByRole('button', { name: 'Thread options' })
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
        await screen.findByRole('menuitem', { name: /Copy link/ })
    }
    mount(true, { onShowInChannel })
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /Show in channel/ }))
    expect(onShowInChannel).toHaveBeenCalledTimes(1)
    cleanup()
    mount()
    await openMenu()
    expect(screen.queryByRole('menuitem', { name: /Show in channel/ })).toBeNull()
})

// One conversation (2026-12-12, "structure" in rowboat): the thread's opening message is a MessageRow
// with the same actions as its replies; it was drawn by hand, and could not be reacted to here.
it('gives the opening message the actions its replies have', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'React to root' }))
    // Optimistic: the reaction shows on the root at once.
    expect(screen.getByText('👍 on root')).toBeInTheDocument()
    await waitFor(() => expect(window.ipc.invoke).toHaveBeenCalledWith('spaces:reactToMessage', expect.objectContaining({ messageId: 'root', emoji: '👍', action: 'add' })))
    expect(screen.getByRole('button', { name: 'Copy link to root' })).toBeInTheDocument()
})

describe('ThreadPane scroll position', () => {
    it('opens on the newest replies and stays pinned there while the content keeps growing', async () => {
        const { list, box } = mount()
        await screen.findByText('reply 2')
        expect(list.scrollTop).toBe(700)
        grow(box, 400)
        expect(list.scrollTop).toBe(1100)
    })

    it('lets go once the reader scrolls up, and keeps their spot across a hide/show', async () => {
        const { list, box, rerender } = mount()
        await screen.findByText('reply 2')
        fireEvent.wheel(list)
        list.scrollTop = 120
        fireEvent.scroll(list)
        grow(box, 400)
        expect(list.scrollTop).toBe(120)
        // Hidden (display:none) drops the geometry; showing again puts it back.
        rerender({ visible: false })
        list.scrollTop = 0
        rerender({ visible: true })
        expect(list.scrollTop).toBe(120)
    })

    it('a scroll the reader did not make, while following, re-pins the bottom', async () => {
        const { list } = mount()
        await screen.findByText('reply 2')
        // Anchoring's compensation for a late layout: no wheel, no pointer.
        list.scrollTop = 400
        fireEvent.scroll(list)
        expect(list.scrollTop).toBe(700)
    })

    it('back from hidden while following lands on the bottom again', async () => {
        const { list, rerender } = mount()
        await screen.findByText('reply 2')
        rerender({ visible: false })
        list.scrollTop = 0
        rerender({ visible: true })
        expect(list.scrollTop).toBe(700)
    })
})

// The first frame mounts only the newest replies (2026-12-14, the follow-up
// in #1692): every body is markdown, so a long thread opened slowly. The
// rest mount on the next frame, and a jump mounts them before it lands.
describe('ThreadPane first paint', () => {
    const many = Array.from({ length: 40 }, (_, i) => message(`m${i + 1}`, `long reply ${i + 1}`, 10 + i, 'root'))
    const frames: FrameRequestCallback[] = []
    const runFrames = () => act(() => {
        for (const cb of frames.splice(0)) cb(performance.now())
    })
    const mountedReplies = () => document.querySelectorAll('[data-mid^="m"]').length
    beforeEach(() => {
        frames.length = 0
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
        vi.stubGlobal('cancelAnimationFrame', () => {})
        const invoke = vi.fn(async (channel: string) => {
            if (channel === 'spaces:listThread') return { root, topic: null, messages: many, hasMore: false, following: false, readOffset: null }
            if (channel === 'spaces:topicSession') return { sessionId: null }
            return {}
        })
        Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
    })

    it('mounts the newest 16 replies first and the rest on the next frame', async () => {
        const { list } = mount()
        await screen.findByText('long reply 40')
        expect(mountedReplies()).toBe(16)
        expect(rowOf('m25')).not.toBeNull()
        expect(rowOf('m24')).toBeNull()
        expect(list.scrollTop).toBe(700)
        runFrames()
        await waitFor(() => expect(mountedReplies()).toBe(40))
        expect(list.scrollTop).toBe(700)
    })

    it('a jump to a reply not yet mounted mounts them all and lands on it, without a fetch', async () => {
        mount()
        await screen.findByText('long reply 40')
        expect(rowOf('m3')).toBeNull()
        await act(async () => {
            requestJump({ topicId: 'root', messageId: 'm3' })
        })
        expect(mountedReplies()).toBe(40)
        expect(scrollIntoView.mock.instances).toContain(rowOf('m3'))
        expect(vi.mocked(window.ipc.invoke).mock.calls.some(([, args]) => (args as { aroundOffset?: number })?.aroundOffset !== undefined)).toBe(false)
    })
})

// The thread's log: the root, an OLD reply the newest page does not hold,
// then the newest page (r1, r2). A window "around" r0 is r0 alone with the
// newest page above it; paging forward from it reaches r1, r2.
const oldReply = message('r0', 'reply 0', 2, 'root')
type Page = { messages: spaces.Message[]; hasMore: boolean; hasMoreAfter?: boolean }
function threadOrg(opts: { getMessage?: () => Promise<{ message: spaces.Message }> } = {}) {
    const invoke = vi.fn(async (channel: string, args: { aroundOffset?: number; afterOffset?: number }) => {
        if (channel === 'spaces:getMessage') return (opts.getMessage ?? (async () => ({ message: oldReply })))()
        if (channel === 'spaces:listThread') {
            const page: Page =
                args.aroundOffset !== undefined
                    ? { messages: [oldReply], hasMore: false, hasMoreAfter: true }
                    : args.afterOffset !== undefined
                      ? { messages: replies, hasMore: false, hasMoreAfter: false }
                      : { messages: replies, hasMore: true }
            return { root, topic: null, ...page, following: false, readOffset: null }
        }
        if (channel === 'spaces:topicSession') return { sessionId: null }
        return {}
    })
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
    return { invoke, calls: (channel: string) => invoke.mock.calls.filter(([c]) => c === channel) }
}
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-mid="${id}"]`)

describe('ThreadPane jump to a reply outside the window', () => {
    it('resolves the offset with one lookup, loads around it, lands on it, and pages forward from the bottom edge', async () => {
        const org = threadOrg()
        const { list, box } = mount()
        await screen.findByText('reply 2')
        await act(async () => {
            requestJump({ topicId: 'root', messageId: 'r0' })
        })
        await screen.findByText('reply 0')
        expect(org.calls('spaces:getMessage')).toHaveLength(1)
        expect(org.calls('spaces:listThread').at(-1)?.[1]).toMatchObject({ aroundOffset: 2 })
        // The window IS the around page — the newest replies are not in it.
        expect(screen.queryByText('reply 2')).toBeNull()
        expect(scrollIntoView.mock.instances).toContain(rowOf('r0'))
        expect(screen.getByText('Jump to latest')).toBeTruthy()
        // The bottom pin is off: growth leaves the landing spot alone.
        list.scrollTop = 100
        fireEvent.scroll(list)
        grow(box, 400)
        expect(list.scrollTop).toBe(100)
        // The bottom edge pages forward; the head re-attaches and the pill goes.
        list.scrollTop = box.scrollHeight - box.clientHeight
        fireEvent.scroll(list)
        await screen.findByText('reply 2')
        expect(org.calls('spaces:listThread').at(-1)?.[1]).toMatchObject({ afterOffset: 2 })
        expect(screen.getByText('reply 0')).toBeTruthy()
        expect(screen.queryByText('Jump to latest')).toBeNull()
    })

    it('uses the offset the producer passed; live replies count on the pill, which reloads the newest page', async () => {
        const org = threadOrg()
        mount()
        await screen.findByText('reply 2')
        await act(async () => {
            requestJump({ topicId: 'root', messageId: 'r0', offset: 2 })
        })
        await screen.findByText('reply 0')
        expect(org.calls('spaces:getMessage')).toHaveLength(0)
        // A live reply refetches the newest page: not merged into the detached window, counted.
        await act(async () => {
            emitLive({ type: 'message', message: { ...root, id: 'live', offset: 99, threadRoot: 'root' } })
        })
        await screen.findByText('Jump to latest · 2 new')
        expect(screen.queryByText('reply 2')).toBeNull()
        fireEvent.click(screen.getByText('Jump to latest · 2 new'))
        await screen.findByText('reply 2')
        expect(org.calls('spaces:listThread').at(-1)?.[1]).not.toHaveProperty('aroundOffset')
        expect(org.calls('spaces:listThread').at(-1)?.[1]).not.toHaveProperty('afterOffset')
        expect(screen.queryByText('reply 0')).toBeNull()
        expect(screen.queryByText('Jump to latest')).toBeNull()
    })

    it('a jump to a message that is gone toasts once and stops', async () => {
        const org = threadOrg({ getMessage: async () => { throw new Error('no such message') } })
        mount()
        await screen.findByText('reply 2')
        await act(async () => {
            requestJump({ topicId: 'root', messageId: 'r-gone' })
        })
        await act(async () => {})
        expect(toastsShown()).toHaveLength(1)
        expect(toastsShown()[0]?.message).toBe('That message is no longer here')
        expect(org.calls('spaces:getMessage')).toHaveLength(1)
        // No around page was asked for, and nothing keeps trying.
        expect(org.calls('spaces:listThread').some(([, a]) => (a as { aroundOffset?: number }).aroundOffset !== undefined)).toBe(false)
        expect(screen.getByText('reply 2')).toBeTruthy()
    })
})

describe('thread follow-ups (Harbor spec §8, 2026-10-27)', () => {
    const hermes = { id: 'hermes', kind: 'agent', displayName: 'Hermes', ownerId: 'alex' }
    const asked = {
        id: 'inv1', agentId: 'hermes', state: 'done', depth: 0, createdAt: '2026-10-27T09:00:00Z', updatedAt: '2026-10-27T09:01:00Z',
        conversation: { spaceId: 'space', threadRootId: 'root' }, trigger: { messageId: 'r1', authorId: 'me', body: 'hi' },
        where: { spaceKind: 'shared', spaceName: 'Space' },
    }
    const answer = { ...message('r3', 'found it', 22, 'root'), author: { memberId: 'hermes', actingMode: 'direct' } } as spaces.Message
    let latest: spaces.Message[] = [answer]
    beforeEach(() => {
        latest = [answer]
        follow.members = [hermes]
        follow.invocations = new Map([['r1', [asked]]])
        const base = window.ipc.invoke as (channel: string, args: unknown) => Promise<unknown>
        let n = 0
        Object.defineProperty(window, 'ipc', {
            configurable: true,
            value: {
                invoke: vi.fn(async (channel: string, args: unknown) => {
                    // Hermes answered last (2026-11-05: only a conversation that is the thread's latest is followed up).
                    if (channel === 'spaces:listThread') return { root, topic: null, messages: [...replies, ...latest], hasMore: false, following: false, readOffset: null }
                    if (channel !== 'spaces:postMessage') return base(channel, args)
                    n += 1
                    return { message: message(`p${n}`, (args as { body: string }).body, 30 + n, 'root'), invocations: [] }
                }),
            },
        })
    })
    afterEach(() => {
        follow.members = []
        follow.invocations = new Map()
    })
    const posted = () => vi.mocked(window.ipc.invoke).mock.calls.filter(([c]) => c === 'spaces:postMessage').map(([, a]) => a as { body: string; peopleOnly?: boolean })

    it('names the agent your next reply goes to, and its × sends one reply to people only', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Send to people only, not Hermes' }))
        expect(screen.getByText('To people only')).toBeTruthy()
        await act(async () => {
            await follow.composer!.onSend('thanks all')
        })
        expect(posted().at(-1)).toMatchObject({ body: 'thanks all', peopleOnly: true })
        // That reply to the people is now the latest, so the next goes to people too, without the flag.
        expect(screen.queryByRole('button', { name: 'Send to people only, not Hermes' })).toBeNull()
        await act(async () => {
            await follow.composer!.onSend('one more')
        })
        expect(posted().at(-1)!.peopleOnly).toBeUndefined()
    })

    it('under a task, addresses a reply to the task and not to a thread root (2026-12-01)', async () => {
        mount(true, { taskId: 'task-1', showBack: false })
        await screen.findByText('reply 2')
        await act(async () => {
            await follow.composer!.onSend('on it')
        })
        expect(posted().at(-1)).toMatchObject({ body: 'on it', taskId: 'task-1' })
        expect(posted().at(-1)).not.toHaveProperty('threadRoot')
        // The thread is part of the task's view: there is nothing to close.
        expect(screen.queryByRole('button', { name: 'Close thread' })).toBeNull()
    })

    it('names no one once someone else has replied after the conversation (2026-11-05)', async () => {
        latest = [answer, message('r4', 'I saw it too', 23, 'root')]
        mount()
        await waitFor(() => expect(screen.getByText('I saw it too')).toBeTruthy())
        expect(screen.queryByRole('button', { name: 'Send to people only, not Hermes' })).toBeNull()
    })

    it('hides while the draft mentions anyone, and for an agent someone else invoked', async () => {
        mount()
        const toPeople = { name: 'Send to people only, not Hermes' }
        await screen.findByRole('button', toPeople)
        act(() => follow.composer!.onDraftChange!('[@Alex](#member:alex) can you?'))
        expect(screen.queryByRole('button', toPeople)).toBeNull()
        act(() => follow.composer!.onDraftChange!('plain'))
        expect(screen.getByRole('button', toPeople)).toBeTruthy()
        cleanup()
        follow.invocations = new Map([['r1', [{ ...asked, trigger: { ...asked.trigger, authorId: 'alex' } }]]])
        mount()
        expect(screen.queryByText('Replying to')).toBeNull()
    })
})

// Live (2026-12-08): only what touches this thread reaches the pane.
describe('ThreadPane live events', () => {
    it('merges a reply from the event, refetches on a reaction to its root, and ignores the rest of the space', async () => {
        const fixture = threadOrg()
        mount()
        await screen.findByText('reply 2')
        const fetched = () => fixture.calls('spaces:listThread').length
        const before = fetched()
        await act(async () => {
            emitLive({ type: 'message', message: message('r3', 'reply 3', 30, 'root') }, 30)
        })
        await screen.findByText('reply 3')
        expect(fetched()).toBe(before)
        await act(async () => {
            emitLive({ type: 'message', message: message('x1', 'elsewhere', 31, 'other-root') }, 31)
            emitLive({ type: 'reaction', action: 'added', reaction: { messageId: 'other-root', emoji: '👍', by: { memberId: 'alex', actingMode: 'direct' } } }, 32)
        })
        expect(fetched()).toBe(before)
        expect(screen.queryByText('elsewhere')).toBeNull()
        await act(async () => {
            emitLive({ type: 'reaction', action: 'added', reaction: { messageId: 'root', emoji: '👍', by: { memberId: 'alex', actingMode: 'direct' } } }, 33)
        })
        expect(fetched()).toBe(before + 1)
    })
})

// Opening lands on your first unread reply (2026-12-15, threadLanding): a reply
// on the newest page is jumped to in place; one further back is read around
// your mark, detached like any jump.
describe('ThreadPane opens on the first unread reply', () => {
    function markedOrg(readOffset: number, newest: Page) {
        const invoke = vi.fn(async (channel: string, args: { aroundOffset?: number }) => {
            if (channel === 'spaces:listThread') {
                const page: Page = args.aroundOffset !== undefined ? { messages: [oldReply], hasMore: false, hasMoreAfter: true } : newest
                return { root, topic: null, ...page, following: true, readOffset }
            }
            if (channel === 'spaces:topicSession') return { sessionId: null }
            return {}
        })
        Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
        return { calls: (channel: string) => invoke.mock.calls.filter(([c]) => c === channel) }
    }

    it('lands on the first unread reply the newest page holds, without another read', async () => {
        const org = markedOrg(20, { messages: replies, hasMore: false })
        mount()
        await screen.findByText('reply 2')
        await act(async () => {})
        expect(scrollIntoView.mock.instances).toContain(rowOf('r2'))
        expect(org.calls('spaces:listThread').every(([, a]) => (a as { aroundOffset?: number }).aroundOffset === undefined)).toBe(true)
        expect(org.calls('spaces:listThread')[0]?.[1]).toMatchObject({ limit: 50 })
    })

    it('reads around the mark when the first unread is older than the newest page', async () => {
        const org = markedOrg(1, { messages: replies, hasMore: true })
        mount()
        await screen.findByText('reply 0')
        expect(org.calls('spaces:listThread').at(-1)?.[1]).toMatchObject({ aroundOffset: 2 })
        expect(screen.queryByText('reply 2')).toBeNull()
        expect(scrollIntoView.mock.instances).toContain(rowOf('r0'))
        expect(screen.getByText('Jump to latest')).toBeTruthy()
    })

    it('opens a thread with nothing unread on the newest replies', async () => {
        const org = markedOrg(21, { messages: replies, hasMore: true })
        mount()
        await screen.findByText('reply 2')
        await act(async () => {})
        expect(scrollIntoView).not.toHaveBeenCalled()
        expect(org.calls('spaces:listThread')).toHaveLength(1)
    })
})

// Standing alone (2026-12-17, Arjun in rowboat): a titled thread says it is a thread, so
// the full view is not mistaken for the channel. Beside Messages it needs no prefix.
describe('the header names a standing-alone thread as a thread', () => {
    it('prefixes "Thread" to a titled thread opened on its own', async () => {
        mount(true, { taskId: 'task-1', showBack: true })
        const header = (await screen.findByRole('button', { name: /Back to/ })).parentElement!
        expect(header.textContent).toMatch(/^Thread/)
    })
    it('leaves the prefix off beside Messages', async () => {
        mount(true, { taskId: 'task-1', showBack: false })
        await waitFor(() => expect(document.querySelector('.spaces-message-list')).toBeInTheDocument())
        expect(screen.queryByText('Thread', { selector: 'span.text-muted-foreground' })).toBeNull()
    })
})

// 2026-12-22, plans/thread-escape-close.md: opening a thread puts the focus
// in its Reply box, where Escape used to do nothing.
describe('Escape in the thread', () => {
    it('closes the pane from an empty Reply box', async () => {
        const onBack = vi.fn()
        mount(true, { onBack })
        await waitFor(() => expect(follow.composer?.onEscape).toBeTruthy())
        act(() => follow.composer!.onDraftChange!(''))
        let handled = false
        act(() => { handled = follow.composer!.onEscape!() })
        expect(handled).toBe(true)
        expect(onBack).toHaveBeenCalledTimes(1)
    })

    it('with a draft, lets go of the focus first and closes on the next Escape', async () => {
        const onBack = vi.fn()
        mount(true, { onBack })
        await waitFor(() => expect(follow.composer?.onEscape).toBeTruthy())
        const box = document.createElement('div')
        box.contentEditable = 'true'
        box.tabIndex = 0
        document.body.appendChild(box)
        box.focus()
        act(() => follow.composer!.onDraftChange!('half a reply'))
        act(() => { follow.composer!.onEscape!() })
        expect(onBack).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(document.body)
        // The next Escape lands on the page, which the pane's own listener closes.
        fireEvent.keyDown(document.body, { key: 'Escape' })
        expect(onBack).toHaveBeenCalledTimes(1)
        box.remove()
    })

    it('leaves an Escape an open menu already claimed', async () => {
        const onBack = vi.fn()
        mount(true, { onBack })
        await waitFor(() => expect(follow.composer?.onEscape).toBeTruthy())
        const menu = document.createElement('div')
        menu.setAttribute('role', 'menu')
        document.body.appendChild(menu)
        fireEvent.keyDown(menu, { key: 'Escape' })
        expect(onBack).not.toHaveBeenCalled()
        menu.remove()
    })

    it('never closes on Escape while a reply is being edited in it', async () => {
        const onBack = vi.fn()
        mount(true, { onBack })
        await waitFor(() => expect(follow.composer?.onEscape).toBeTruthy())
        const edit = document.createElement('div')
        edit.className = 'space-composer space-composer-edit'
        document.querySelector('.spaces-message-list')!.appendChild(edit)
        fireEvent.keyDown(document.body, { key: 'Escape' })
        expect(onBack).not.toHaveBeenCalled()
        edit.remove()
        fireEvent.keyDown(document.body, { key: 'Escape' })
        expect(onBack).toHaveBeenCalledTimes(1)
    })
})
