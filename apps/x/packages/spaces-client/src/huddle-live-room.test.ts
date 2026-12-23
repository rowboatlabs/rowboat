import { describe, expect, it } from 'vitest'
import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { LiveTranscript } from './huddle-live-lines.js'
import { CUE_QUIET_MS, MAX_EXCHANGE, RoomFloor, TURN_QUIET_MS, floorGiven, liveRoomHistory, liveRoomInstructions, liveRoomVoices, namedByPerson, passedCue, passesTo, turnsBetween, withFullNames } from './huddle-live-room.js'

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

describe('the first of a name', () => {
    const bots = [{ id: 'S', name: 'sparta-cloud' }, { id: 'R', name: 'Release Bot' }, { id: 'M', name: 'Mimi' }]
    it.each([
        ['What about Sparta?', 'S'],
        ['Hey Sparta how is it going', 'S'],
        ['Sparta, any news?', 'S'],
        ['Sparta can you check that', 'S'],
        ["Yeah, you don't live anywhere, Sparta", 'S'],
        ['sparta-cloud, any news?', 'S'],
        ['Sparta Cloud, any news?', 'S'],
        ['Release the build when it is ready', null],
        ['When is the release', null],
        ['We are spartan about it', null],
    ])('%s', (text, id) => expect(new RoomFloor(bots, 'M').heard(text, 0)?.to ?? null).toBe(id))
    it('is left alone when two agents share it, and lets one be asked about', () => {
        expect(withFullNames('Ask Sparta', [{ id: '1', name: 'sparta-cloud' }, { id: '2', name: 'sparta-local' }])).toBe('Ask Sparta')
        expect(withFullNames('Mimi, ask Sparta', bots)).toBe('Mimi, ask sparta-cloud')
    })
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
        floor.heard('You two talk it over', -5000)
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
        other.heard('You two talk it over', -5000)
        other.tick(0, true)
        other.heard('yeah', 500)
        expect(speak(other, 'Pearl, all good?', 600)).toMatchObject({ move: { to: 'P' } })
    })

    it('sends them back to the person after enough turns', () => {
        const floor = new RoomFloor(team, 'M')
        floor.heard('You two talk it over', -5000)
        for (let i = 0; i < MAX_EXCHANGE; i++) expect(speak(floor, floor.holder === 'M' ? 'Pearl, and you?' : 'Mimi, and you?', i * 5000)).toHaveProperty('move')
        expect(speak(floor, 'Pearl, and you?', MAX_EXCHANGE * 5000)).toEqual({ wrapUp: 'M' })
    })
})

describe('agents turning to each other unasked', () => {
    it.each([
        ['Mimi, getting back to you, what do you think?', 0],
        ['How is the weather there?', 0],
        ['Hey guys, I am doing good. How about you?', 0],
        ['Let us discuss the login bug', 0],
        ['What is Pearl up to?', 1],
        ['What do you guys think?', 1],
        ['I just want you guys to speak with each other', MAX_EXCHANGE],
        ['Talk it over', MAX_EXCHANGE],
        ['Mimi, discuss it with Pearl', MAX_EXCHANGE],
        ['Yeah, go on', null],
    ])('%s', (text, turns) => expect(turnsBetween(text, team, 'M')).toBe(turns))

    it('keeps the floor where the person put it', () => {
        const floor = new RoomFloor(team, 'P')
        floor.heard('Mimi, getting back to you, what do you think?', 0)
        expect(speak(floor, 'Straightforward. Does that sound right, Pearl?', 1000)).toEqual({ kept: 'M' })
        expect(floor.holder).toBe('M')
    })
    it('lets one asked about another turn to them, who does not turn back', () => {
        const floor = new RoomFloor(team, 'M')
        floor.take('M')
        floor.heard('You guys, any news?', 0)
        expect(speak(floor, 'Mine is in. Pearl, and you?', 1000)).toMatchObject({ move: { to: 'P' } })
        expect(speak(floor, 'All good. Mimi, does that match?', 5000)).toEqual({ kept: 'P' })
    })
    it('lets it turn to the one the decision model chose too late', () => {
        const floor = new RoomFloor(team, 'M')
        floor.heard('How does the new design look?', 0)
        floor.tick(300, true)
        expect(floor.chosen('P', 1200)).toBeNull()
        expect(speak(floor, 'Pearl, that one is yours.', 1300)).toMatchObject({ move: { to: 'P' } })
    })
})

describe('a room of more than two', () => {
    const room = [...team, { id: 'A', name: 'Atlas' }, { id: 'S', name: 'sparta-cloud' }]
    it('goes round once when all of them are asked, each told who is left', () => {
        const floor = new RoomFloor(room, 'M')
        floor.heard('What do you all think?', 0)
        expect(speak(floor, 'Ship it. Pearl, and you?', 1000)).toMatchObject({ move: { to: 'P', left: ['A', 'S'] } })
        expect(passedCue('Mimi', 'And you?', ['Atlas', 'sparta-cloud'])).toContain('Atlas and sparta-cloud are still to be heard: when you have said your part, turn to Atlas')
        expect(speak(floor, 'Not yet. sparta-cloud, and you?', 5000)).toMatchObject({ move: { to: 'S', left: ['A'] } })
        const last = speak(floor, 'Fine by me. Atlas, you?', 10_000)
        expect(last).toMatchObject({ move: { to: 'A' } })
        expect(last).not.toHaveProperty('move.left')
        expect(speak(floor, 'Agreed. Mimi, right?', 15_000)).toEqual({ kept: 'A' })
    })
    it('starts over with the next thing the person says', () => {
        const floor = new RoomFloor(room, 'M')
        floor.heard('What do you all think?', 0)
        floor.heard('Atlas, just you then.', 5000)
        expect(speak(floor, 'Ship it. Pearl, agree?', 6000)).toEqual({ kept: 'A' })
    })
    it('counts what may be passed from the one chosen, not the one before', () => {
        const floor = new RoomFloor(room, 'M')
        floor.heard('Can Pearl and Atlas both look at the login?', 0)
        expect(floor.undecided).toBe(true)
        floor.chosen('P', 400)
        expect(speak(floor, 'On it. Atlas, you too?', 1000)).toMatchObject({ move: { to: 'A' } })
        expect(speak(floor, 'Sure. Pearl, first?', 5000)).toEqual({ kept: 'A' })
    })
    it('leaves "the other guy" to the decision model, as it could be any of them', () => {
        const floor = new RoomFloor(room, 'M')
        expect(floor.heard('What about the other guy?', 0)).toBeNull()
        expect(floor.undecided).toBe(true)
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
        // Said by every agent when it was the example of small talk (2026-12-24).
        expect(text).not.toContain('login')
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
