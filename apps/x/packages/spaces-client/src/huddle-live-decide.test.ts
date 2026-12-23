import { describe, expect, it } from 'vitest'
import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { askForNumber, scoresFromNumber, speakerDecision, speakerFrom } from './huddle-live-decide.js'
import { RoomFloor } from './huddle-live-room.js'

// Whose turn it is when the person names nobody (2026-12-23).

const team = [{ id: 'M', name: 'Mimi', about: 'the iOS app' }, { id: 'S', name: 'Sparta', about: 'the backend' }]

describe('what is asked', () => {
    it('says who does what and what was said, with a question for each agent', () => {
        const lines: HuddleLine[] = [{ who: 'agent', text: 'The build is up.', speaker: { id: 'M', name: 'Mimi' } }, { who: 'you', text: 'Why is the API slow?' }]
        const { input, questions } = speakerDecision(team, lines, 'M')
        expect(input).toContain('- Sparta: the backend')
        expect(input).toContain('Last to talk with the person: Mimi')
        expect(input.endsWith('Mimi: The build is up.\nPerson: Why is the API slow?')).toBe(true)
        expect(questions).toHaveLength(2)
    })
    it('stays within what the gateway takes, keeping the newest', () => {
        const room = Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, name: `Agent ${i} ${'n'.repeat(60)}`, about: 'x'.repeat(900) }))
        const { input, questions } = speakerDecision(room, Array.from({ length: 40 }, (_, i) => ({ who: 'you' as const, text: `${'y'.repeat(900)} ${i}` })), '0')
        expect(input.length).toBeLessThanOrEqual(8000)
        expect(input.endsWith(' 39')).toBe(true)
        expect(Math.max(...questions.map((q) => q.length))).toBeLessThanOrEqual(600)
    })
})

describe('what the scores mean', () => {
    it.each([
        [[0.08, 0.91], 'S'],
        [[0.2, 0.55], 'M'],
        [[0.8, 0.85], 'M'],
        [[0.9, 0.1], 'M'],
        [[null, 0.7], 'S'],
        [[null, null], 'M'],
    ])('%j', (scores, to) => expect(speakerFrom(team, scores, 'M')).toBe(to))

    it('reads a chat model’s number, and nothing else', () => {
        expect(speakerFrom(team, scoresFromNumber('2', 2)!, 'M')).toBe('S')
        expect(speakerFrom(team, scoresFromNumber(' 0.', 2)!, 'S')).toBe('S')
        expect(scoresFromNumber('3', 2)).toBeNull()
        expect(scoresFromNumber('Sparta, I think', 2)).toBeNull()
        expect(askForNumber({ input: 'x', questions: ['a?', 'b?'] }).prompt).toContain('1. a?\n2. b?')
    })
})

describe('the floor', () => {
    it('is open only when nobody is named, and it is more than a reaction', () => {
        const open = (text: string) => { const f = new RoomFloor(team, 'M'); f.heard(text, 0); return f.undecided }
        expect(open('Why is the API slow?')).toBe(true)
        expect(open('Mimi, why is it slow?')).toBe(false)
        expect(open('Sounds good')).toBe(false)
        expect(open('yeah okay')).toBe(false)
    })
    it('goes to the one chosen, who is asked to answer soon after', () => {
        const floor = new RoomFloor(team, 'M')
        floor.heard('Why is the API slow?', 0)
        expect(floor.chosen('S', 500)).toMatchObject({ to: 'S', why: 'chosen', since: 0 })
        expect(floor.tick(600, false)).toBeNull()
        expect(floor.tick(700, false)).toEqual({ cue: { to: 'S', words: 'Why is the API slow?' } })
    })
    it('stays once the one who has it is heard answering, but not for what it was saying before', () => {
        const late = new RoomFloor(team, 'M')
        late.heard('Why is the API slow?', 0)
        late.tick(400, true)
        expect(late.chosen('S', 500)).toBeNull()
        const cutIn = new RoomFloor(team, 'M')
        cutIn.tick(0, true)
        cutIn.heard('Why is the API slow?', 300)
        expect(cutIn.chosen('S', 700)).not.toBeNull()
    })
})
