import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { directLabel, hasHome, isHomeSpace, isSelfDirect } from './spaces-direct'

// A person's Home is its own space beside their notes to self (2026-12-25,
// harbor spec §8 Your Rowboat on the server): the two have the same shape, and
// only the mark tells them apart. Nobody's switch renames anything.

const space = (participants: string[], extra: Partial<spaces.Space> = {}) => ({ id: 's', kind: 'direct', name: 'dm', participants, ...extra } as unknown as spaces.Space)
const member = (id: string, extra: Partial<spaces.Member> = {}) => ({ id, kind: 'human', displayName: id.toUpperCase(), ...extra } as spaces.Member)

describe('a direct space’s label', () => {
    it('is “<you> (you)” for notes to self, whatever your switch says, and “Home” for your Home', () => {
        expect(directLabel(space(['me']), [member('me')], 'me')).toBe('ME (you)')
        expect(directLabel(space(['me']), [member('me', { home: true })], 'me')).toBe('ME (you)')
        expect(directLabel(space(['me'], { home: true }), [member('me', { home: true })], 'me')).toBe('Home')
    })
    it('tells your Home from your notes to self by the mark alone', () => {
        expect(isSelfDirect(space(['me']), 'me')).toBe(true)
        expect(isHomeSpace(space(['me']), 'me')).toBe(false)
        expect(isSelfDirect(space(['me'], { home: true }), 'me')).toBe(false)
        expect(isHomeSpace(space(['me'], { home: true }), 'me')).toBe(true)
        expect(isHomeSpace(space(['them'], { home: true }), 'me')).toBe(false)
    })
    it('stays the other person in a DM, whether or not either of you has a Home', () => {
        expect(directLabel(space(['me', 'them']), [member('me', { home: true }), member('them', { home: true })], 'me')).toBe('THEM')
    })
    it('reads Home only from a member who turned it on', () => {
        expect(hasHome(undefined)).toBe(false)
        expect(hasHome(member('me'))).toBe(false)
        expect(hasHome(member('me', { home: true }))).toBe(true)
    })
})
