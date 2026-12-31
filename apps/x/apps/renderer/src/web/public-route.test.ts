import { describe, expect, it } from 'vitest'
import { APEX_HOST } from './config'
import { mergeNewest, type Listing } from './public-listing'
import { parsePublicPath, publicOrgUrl, publicPath } from './public-route'

describe('the public page’s address', () => {
    it('round-trips a space and a thread, and is nothing else’s', () => {
        const target = { address: `acme.${APEX_HOST}`, spaceId: '01S', threadId: '01M' }
        expect(parsePublicPath(publicPath(target))).toEqual(target)
        expect(parsePublicPath(`/public/acme.${APEX_HOST}/01S`)).toEqual({ address: `acme.${APEX_HOST}`, spaceId: '01S' })
        for (const path of ['/', '/acme/s/01S', '/public', '/public/acme', '/public/%E0%A4%A']) expect(parsePublicPath(path)).toBeNull()
    })

    it('opens only an org on this deployment', () => {
        expect(publicOrgUrl(`acme.${APEX_HOST}`)).toBe(`https://acme.${APEX_HOST}`)
        for (const address of ['evil.example', APEX_HOST, `.${APEX_HOST}`, `evil.example/.${APEX_HOST}`, `evil.example#.${APEX_HOST}`, `a@b.${APEX_HOST}`, `x${APEX_HOST}`]) expect(publicOrgUrl(address), address).toBeNull()
    })
})

describe('a poll', () => {
    const page = (offsets: number[], hasMore: boolean): Listing => ({
        space: { id: 'S', name: 's', orgName: 'o', access: { read: true, post: false, agents: false } },
        messages: offsets.map((offset) => ({ id: `m${offset}`, author: { name: 'A', kind: 'human' }, body: '', postedAt: '2026-12-25T00:00:00.000Z', offset, replyCount: 0, reactions: [] })),
        hasMore,
    })
    const offsets = (l: Listing) => l.messages.map((m) => m.offset)

    it('keeps the older messages already loaded', () => {
        const merged = mergeNewest(page([1, 2, 3, 4], false), page([3, 4, 5], true))
        expect([offsets(merged), merged.hasMore]).toEqual([[1, 2, 3, 4, 5], false])
    })
    it('starts over when it doesn’t reach what is shown, so no gap is hidden', () => {
        const merged = mergeNewest(page([1, 2], false), page([8, 9], true))
        expect([offsets(merged), merged.hasMore]).toEqual([[8, 9], true])
    })
})
