import { describe, expect, it } from 'vitest'
import { containsRowboatAddress, containsServerRowboatAddress, mentionedMemberIds } from './spaces-mentions'

describe('containsRowboatAddress', () => {
    it('is the token the composer emits, anywhere outside code', () => {
        expect(containsRowboatAddress('[@rowboat](#rowboat) move SSO to P1')).toBe(true)
        expect(containsRowboatAddress('yes — [@rowboat](#rowboat) move SSO to P1')).toBe(true)
        expect(containsRowboatAddress('([@rowboat](#rowboat) can you tidy this?)')).toBe(true)
    })

    it('never the bare word — that is prose, not an address', () => {
        expect(containsRowboatAddress('@rowboat move SSO to P1')).toBe(false)
        expect(containsRowboatAddress('we should ship spaces this week')).toBe(false)
        expect(containsRowboatAddress('the rowboat brand is growing on me')).toBe(false)
        expect(containsRowboatAddress('mail me at team@rowboat.com')).toBe(false)
    })

    it('code is citation, not address', () => {
        expect(containsRowboatAddress('the trigger is `[@rowboat](#rowboat)` in a message')).toBe(false)
        expect(containsRowboatAddress('```\n[@rowboat](#rowboat) do the thing\n```')).toBe(false)
        expect(containsRowboatAddress('```ts\nsend("[@rowboat](#rowboat) hi")')).toBe(false) // unterminated fence
    })
})

// Your agent on the server (2026-12-24) has its own token: this computer's
// agent is asked by one, Harbor by the other, and never both by either.
describe('containsServerRowboatAddress', () => {
    it('is its own token, and the local one is not it', () => {
        expect(containsServerRowboatAddress('[@rowboat](#rowboat-server) what did I miss?')).toBe(true)
        expect(containsServerRowboatAddress('[@rowboat](#rowboat) what did I miss?')).toBe(false)
        expect(containsRowboatAddress('[@rowboat](#rowboat-server) what did I miss?')).toBe(false)
    })

    it('code is citation, not address', () => {
        expect(containsServerRowboatAddress('the trigger is `[@rowboat](#rowboat-server)`')).toBe(false)
    })
})

describe('mentionedMemberIds (2026-09-30)', () => {
    it('reads the member tokens a draft names, once each, in order — never @rowboat or a bare @word', () => {
        expect(mentionedMemberIds('[@Echo](#member:echo) and [@Harsh](#member:harsh), again [@Echo](#member:echo), [@rowboat](#rowboat) @plain')).toEqual(['echo', 'harsh'])
    })
})
