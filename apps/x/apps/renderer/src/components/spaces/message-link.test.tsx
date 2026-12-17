import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpaceMarkdown, SpaceNavProvider, SpaceRefsProvider } from './space-markdown'
import { SpaceMembersProvider } from './member-text'
import { MessageLinkCards } from './message-link'

// A pasted message link reads as Slack's (2026-12-11): "Arjun in #general" in
// the text and a quote card of the message under the post, loaded with the
// reader's own access.

const GENERAL = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
const HIDDEN = '01ARZ3NDEKTSV4RRFFQ69G5FB9'
const refs = { orgId: 'org', spaceId: GENERAL, orgAddress: 'spaces.example.com' }
const { listing } = vi.hoisted(() => ({
    listing: {
        id: 'org', name: 'Org', address: 'spaces.example.com', baseUrl: 'https://spaces.example.com', memberId: 'me', authKind: 'dev',
        spaces: [{ id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', name: 'general', createdAt: '', kind: 'shared' }],
        directs: [],
        directLabels: {},
    },
}))
vi.mock('@/hooks/use-spaces', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/hooks/use-spaces')>()),
    useSpacesOrgs: () => ({ orgs: [listing], loading: false, refresh: async () => {} }),
}))

const LINKED = '01M9HT1NBNZ8CNN8NFZ7NXV8HB'
const link = (space: string, id: string) => `https://spaces.example.com/s/${space}/m/${id}`
const message = {
    id: LINKED, spaceId: GENERAL, author: { memberId: 'arjun', actingMode: 'direct' }, body: 'Folks, **lets** skip standup today',
    postedAt: '2026-08-21T10:00:00.000Z', offset: 1, replyCount: 0, replyAuthors: [], reactions: [],
}
const invoke = vi.fn()
const onOpenMessage = vi.fn()

beforeEach(() => {
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
    invoke.mockReset().mockImplementation(async (channel: string, args: { messageId: string }) => {
        if (channel === 'spaces:getMessage' && args.messageId === LINKED) return { message }
        throw new Error('not_found')
    })
    onOpenMessage.mockReset()
})
afterEach(cleanup)

function inPane(children: React.ReactNode) {
    return render(
        <SpaceRefsProvider refs={refs}>
            <SpaceMembersProvider members={new Map([['arjun', 'Arjun']])}>
                <SpaceNavProvider onOpenFile={vi.fn()} onOpenMessage={onOpenMessage}>{children}</SpaceNavProvider>
            </SpaceMembersProvider>
        </SpaceRefsProvider>,
    )
}

describe('a message link', () => {
    it('reads as whose message it is and where, and opens it', async () => {
        inPane(<SpaceMarkdown body={`see ${link(GENERAL, LINKED)}`} />)
        fireEvent.click(await screen.findByRole('button', { name: /Arjun in #general/ }))
        expect(onOpenMessage).toHaveBeenCalledWith('org', GENERAL, LINKED)
    })

    it('keeps an explicit label', async () => {
        inPane(<SpaceMarkdown body={`see [the plan](${link(GENERAL, LINKED)})`} />)
        expect(await screen.findByRole('button', { name: /the plan/ })).toBeTruthy()
    })

    it('quotes the message in a card under the post', async () => {
        inPane(<MessageLinkCards body={`see ${link(GENERAL, LINKED)}`} messageId="01M9HT5WPSAQVB92WX7EAZT436" />)
        const card = await screen.findByText('Folks, lets skip standup today')
        expect(screen.getByText('Posted in #general')).toBeTruthy()
        fireEvent.click(card)
        expect(onOpenMessage).toHaveBeenCalledWith('org', GENERAL, LINKED)
    })

    it('shows no card for a message the reader cannot open', async () => {
        const { container } = inPane(<MessageLinkCards body={`see ${link(HIDDEN, LINKED)} and ${link(GENERAL, '01M9HT1NBNZ8CNN8NFZ7NXV8H1')}`} />)
        await new Promise((r) => setTimeout(r, 0))
        expect(container.querySelector('[data-message-link-card]')).toBeNull()
    })
})
