import { describe, expect, it } from 'vitest'
import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { LiveTranscript } from './huddle-live-lines.js'
import { CUE_QUIET_MS, MAX_EXCHANGE, RoomFloor, TURN_QUIET_MS, floorGiven, liveRoomHistory, liveRoomInstructions, liveRoomVoices, namedByPerson, passesTo } from './huddle-live-room.js'

// A group on GPT-Live (2026-12-23): who has the floor, from the words and the sound alone.

const team = [{ id: 'M', name: 'Mimi' }, { id: 'P', name: 'Pearl' }]
const who = (text: string) => namedByPerson(text, team)?.id ?? null

describe('who the person means', () => {
    it.each([
        ['Pearl, how is the login work going?', 'P'],
        ['Hey Pearl can you check that', 'P'],
        ['What do you think, Pearl?', 'P'],
        ['What did Pearl do yesterday', 'P'],
        ['Pearl, ask Mimi about it', 'P'],
        ['Mimi and Pearl, talk it over', null],
        ['Pearl, how is it going? Mimi said it was done.', 'P'],
        ['It still flickers', null],
        ['I bought pearls', null],
    ])('%s', (text, id) => expect(who(text)).toBe(id))
})

describe('an agent turning to another', () => {
    it.each([
        ['The fix is in. Pearl, how does that look to you?', 'P'],
        ['That one is yours, Pearl.', 'P'],
        ['I asked Pearl about it yesterday.', null],
        ['Pearl said it is done.', null],
        ['Pearl, nice one. Anyway, what should we do next?', null],
    ])('%s', (text, id) => expect(passesTo(text, team, 'M')?.id ?? null).toBe(id))
})

/** Says something with the floor from `at`, and goes quiet; what the floor decided. */
const speak = (floor: RoomFloor, words: string, at: number) => {
    floor.tick(at, true)
    floor.said(floor.holder, words)
    floor.tick(at + 1000, true)
    expect(floor.tick(at + 1000 + TURN_QUIET_MS - 1, false)).toBeNull()
    return floor.tick(at + 1000 + TURN_QUIET_MS, false)
}

describe('the floor', () => {
    it('moves the moment the person names someone, once, and asks them to answer only if they have not', () => {
        const floor = new RoomFloor(team, 'M')
        expect(floor.heard('What about', 0)).toBeNull()
        expect(floor.heard(' Pearl', 200)).toMatchObject({ to: 'P', why: 'named', words: 'What about Pearl' })
        expect(floor.heard(' then?', 400)).toBeNull()
        expect(floor.tick(400 + CUE_QUIET_MS - 1, false)).toBeNull()
        expect(floor.tick(400 + CUE_QUIET_MS, false)).toEqual({ cue: { to: 'P', words: 'What about Pearl then?' } })
        expect(floor.tick(5000, false)).toBeNull()
    })

    it('does not ask when they are already answering', () => {
        const floor = new RoomFloor(team, 'M')
        floor.heard('Pearl, hi', 0)
        floor.tick(600, true)
        expect(floor.tick(600 + CUE_QUIET_MS, false)).toBeNull()
    })

    it('passes when an agent turns to another and has gone quiet', () => {
        const floor = new RoomFloor(team, 'M')
        expect(speak(floor, 'It is in. Pearl, all good?', 0)).toMatchObject({ move: { to: 'P', why: 'passed', words: 'It is in. Pearl, all good?', since: 1000 } })
        expect(floor.holder).toBe('P')
        // What the other one goes on saying is not heard.
        expect(floor.said('M', ' And another thing')).toBe(false)
    })

    it('stays when the person cut in, but not for a "yeah"', () => {
        const floor = new RoomFloor(team, 'M')
        floor.tick(0, true)
        floor.heard('wait hold on a second', 500)
        expect(speak(floor, 'Pearl, all good?', 600)).toBeNull()
        const other = new RoomFloor(team, 'M')
        other.tick(0, true)
        other.heard('yeah', 500)
        expect(speak(other, 'Pearl, all good?', 600)).toMatchObject({ move: { to: 'P' } })
    })

    it('sends them back to the person after enough turns', () => {
        const floor = new RoomFloor(team, 'M')
        for (let i = 0; i < MAX_EXCHANGE; i++) expect(speak(floor, floor.holder === 'M' ? 'Pearl, and you?' : 'Mimi, and you?', i * 5000)).toHaveProperty('move')
        expect(speak(floor, 'Pearl, and you?', MAX_EXCHANGE * 5000)).toEqual({ wrapUp: 'M' })
    })
})

describe('what they are told', () => {
    const lines: HuddleLine[] = [
        { who: 'you', text: 'Morning.' },
        { who: 'agent', text: 'Hi there.', speaker: { id: 'M', name: 'Mimi' } },
        { who: 'agent', text: 'Hello.', speaker: { id: 'P', name: 'Pearl' } },
    ]
    it('says who said what, and keeps the newest that fits', () => {
        expect(floorGiven(lines)).toContain('The person: Morning.\nMimi: Hi there.')
        const long = floorGiven([{ who: 'you', text: 'x'.repeat(5000) }, { who: 'you', text: 'last words' }], 'y'.repeat(900))
        expect(long.length).toBeLessThanOrEqual(1800)
        expect(long).toContain('last words')
    })
    it('gives a dropped call only its own lines as its own', () => {
        expect(liveRoomHistory(lines, 'P').map((i) => i.role)).toEqual(['user', 'developer', 'assistant', 'developer'])
    })
    it('gives each its own voice, the picked one first', () => {
        expect([...liveRoomVoices(team).values()]).toEqual(['meridian', 'gleam'])
        expect([...liveRoomVoices(team, { P: 'meridian' }).entries()]).toEqual([['P', 'meridian'], ['M', 'gleam']])
        expect(new Set(liveRoomVoices(team, { M: 'halo', P: 'halo' }).values()).size).toBe(2)
    })
    it('names the others, and ends on the group rules', () => {
        const text = liveRoomInstructions({ ...team[0]!, briefing: 'Merged it.' }, [{ ...team[1]!, about: 'design' }])
        expect(text.indexOf('Merged it.')).toBeLessThan(text.indexOf('Also on the call: Pearl (design)'))
    })
})

describe('the transcript', () => {
    it('starts a new line for another agent, however quickly it follows', () => {
        const t = new LiveTranscript()
        t.add('agent', 'All good?', 0, 500, team[0])
        t.add('agent', 'Yes.', 600, 700, team[1])
        t.add('agent', ' Shipping.', 700, 900, team[1])
        expect(t.final().map((l) => [l.speaker?.name, l.text])).toEqual([['Mimi', 'All good?'], ['Pearl', 'Yes. Shipping.']])
    })
})
