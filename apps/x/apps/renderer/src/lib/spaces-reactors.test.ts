import { describe, expect, it } from 'vitest'
import { reactorNames, reactorsSelfFirst } from './spaces-reactors'

const names: Record<string, string> = { a: 'Arjun', h: 'Harsh', g: 'Gagan', p: 'Prakhar', r: 'Ramnique', t: 'Tushar', k: 'Akhil', s: 'Sam' }
const nameOf = (id: string) => (id === 'me' ? 'You' : names[id] ?? id)

describe('reactorNames (2026-12-20)', () => {
    it('reads one, two and three people naturally', () => {
        expect(reactorNames(['h'], nameOf)).toBe('Harsh')
        expect(reactorNames(['h', 'g'], nameOf)).toBe('Harsh and Gagan')
        expect(reactorNames(['h', 'g', 'a'], nameOf)).toBe('Harsh, Gagan and Arjun')
    })

    it('puts the reader first as You, whenever they reacted', () => {
        expect(reactorNames(['me'], nameOf, 'me')).toBe('You')
        expect(reactorNames(['h', 'g', 'me'], nameOf, 'me')).toBe('You, Harsh and Gagan')
        expect(reactorNames(['h', 'g'], nameOf, 'me')).toBe('Harsh and Gagan')
    })

    it('folds everyone past five names into "and N others"', () => {
        expect(reactorNames(['h', 'g', 'a', 'p', 'r', 't', 'k', 'me'], nameOf, 'me')).toBe('You, Harsh, Gagan, Arjun, Prakhar and 3 others')
    })

    it('names a sixth person rather than writing "and 1 other"', () => {
        expect(reactorNames(['h', 'g', 'a', 'p', 'r', 't'], nameOf)).toBe('Harsh, Gagan, Arjun, Prakhar, Ramnique and Tushar')
        expect(reactorNames(['h', 'g', 'a', 'p', 'r', 't', 'k'], nameOf)).toBe('Harsh, Gagan, Arjun, Prakhar, Ramnique and 2 others')
    })

    it('keeps the order people reacted in, apart from the reader', () => {
        expect(reactorsSelfFirst(['h', 'me', 'g'], 'me')).toEqual(['me', 'h', 'g'])
        expect(reactorsSelfFirst(['h', 'g'], 'me')).toEqual(['h', 'g'])
        expect(reactorsSelfFirst(['h', 'g'])).toEqual(['h', 'g'])
    })
})
