import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { directLabel, hasHome, isHomeSpace, isSelfDirect } from './spaces-direct'

// A person's Home is its own space beside their notes to self (2026-12-25,
// harbor spec §8 Your Rowboat on the server), and a channel since 2026-12-26:
// a shared space marked with whose it is. Their notes to self is a DM, as it
// always was, and nobody's switch renames anything.

const direct = (participants: string[]) => ({ id: 'd', kind: 'direct', name: 'dm', participants } as unknown as spaces.Space)
const channel = (extra: Partial<spaces.Space> = {}) => ({ id: 's', kind: 'shared', name: 'Home', visibility: 'private', ...extra } as unknown as spaces.Space)
const member = (id: string, extra: Partial<spaces.Member> = {}) => ({ id, kind: 'human', displayName: id.toUpperCase(), ...extra } as spaces.Member)

describe('Home and notes to self', () => {
    it('labels notes to self “<you> (you)”, whatever your switch says', () => {
        expect(directLabel(direct(['me']), [member('me')], 'me')).toBe('ME (you)')
        expect(directLabel(direct(['me']), [member('me', { home: true })], 'me')).toBe('ME (you)')
    })
    it('tells your Home by its mark: a channel that is yours, never your notes to self or another channel', () => {
        expect(isSelfDirect(direct(['me']), 'me')).toBe(true)
        expect(isHomeSpace(direct(['me']), 'me')).toBe(false)
        expect(isHomeSpace(channel({ home: 'me' }), 'me')).toBe(true)
        expect(isSelfDirect(channel({ home: 'me' }), 'me')).toBe(false)
        expect(isHomeSpace(channel({ home: 'them' }), 'me')).toBe(false)
        expect(isHomeSpace(channel(), 'me')).toBe(false)
    })
    it('stays the other person in a DM, whether or not either of you has a Home', () => {
        expect(directLabel(direct(['me', 'them']), [member('me', { home: true }), member('them', { home: true })], 'me')).toBe('THEM')
    })
    it('reads Home only from a member who turned it on', () => {
        expect(hasHome(undefined)).toBe(false)
        expect(hasHome(member('me'))).toBe(false)
        expect(hasHome(member('me', { home: true }))).toBe(true)
    })
})
