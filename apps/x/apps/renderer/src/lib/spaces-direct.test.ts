import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { directLabel, hasHome } from './spaces-direct'

// Notes to self is named "Home" once its person turns Home on (2026-12-24,
// harbor spec §8 Your Rowboat on the server). Nobody else's switch renames anything.

const space = (participants: string[]) => ({ id: 's', kind: 'direct', name: 'dm', participants } as unknown as spaces.Space)
const member = (id: string, extra: Partial<spaces.Member> = {}) => ({ id, kind: 'human', displayName: id.toUpperCase(), ...extra } as spaces.Member)

describe('a direct space’s label', () => {
    it('is “<you> (you)” for notes to self, and “Home” once you turn Home on', () => {
        expect(directLabel(space(['me']), [member('me')], 'me')).toBe('ME (you)')
        expect(directLabel(space(['me']), [member('me', { home: true })], 'me')).toBe('Home')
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
