import { describe, expect, it } from 'vitest'
import { containsRowboatAddress, mentionedMemberIds } from './spaces-mentions'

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

describe('mentionedMemberIds (2026-09-30)', () => {
    it('reads the member tokens a draft names, once each, in order — never @rowboat or a bare @word', () => {
        expect(mentionedMemberIds('[@Echo](#member:echo) and [@Harsh](#member:harsh), again [@Echo](#member:echo), [@rowboat](#rowboat) @plain')).toEqual(['echo', 'harsh'])
    })

    it('reads a tag’s member without its ?tag (2026-12-17)', () => {
        expect(mentionedMemberIds('[@Echo](#member:echo?tag) and [@Echo](#member:echo)')).toEqual(['echo'])
    })
})
