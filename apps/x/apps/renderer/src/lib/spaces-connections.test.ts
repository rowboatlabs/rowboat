import { describe, expect, it } from 'vitest'
import {
    agentAccessSummary, appOffers, argumentText, callState, toolRunStalled,
    configFields, configFromValues, configProblems, connectionLogo, connectionStatusLabel, initialValues, refusalText,
} from './spaces-connections'

// A trigger's setup form is drawn from the JSON Schema its app publishes
// (spec §8 Space connections, 2026-11-28): these pin what the form asks for,
// what blocks Save, and that a trigger nobody touched is sent back as it was.

const schema = {
    type: 'object',
    properties: {
        team_id: { type: 'string', title: 'Team', description: 'The team whose issues are posted' },
        state: { type: 'string', enum: ['open', 'closed'], default: 'open' },
        min_priority: { type: 'integer', title: 'Lowest priority' },
        include_drafts: { type: 'boolean', title: 'Include drafts' },
        labels: { type: 'array', items: { type: 'string' } },
        note: { type: ['string', 'null'] },
    },
    required: ['team_id', 'state'],
}

describe('configFields', () => {
    it('reads each property as the input it needs, in the schema’s order', () => {
        const fields = configFields(schema)
        expect(fields.map((f) => [f.key, f.kind, f.required])).toEqual([
            ['team_id', 'string', true],
            ['state', 'enum', true],
            ['min_priority', 'number', false],
            ['include_drafts', 'boolean', false],
            ['labels', 'text', false],
            ['note', 'string', false],
        ])
        expect(fields[0]).toMatchObject({ label: 'Team', description: 'The team whose issues are posted' })
        // No title: the key, which is what Harbor's refusal names.
        expect(fields[1]).toMatchObject({ label: 'state', options: ['open', 'closed'], default: 'open' })
    })

    it('asks for nothing when the trigger needs nothing, and still asks for a required field the schema does not describe', () => {
        expect(configFields({})).toEqual([])
        expect(configFields({ type: 'object', properties: {} })).toEqual([])
        expect(configFields({ required: ['repo'] })).toEqual([{ key: 'repo', label: 'repo', required: true, kind: 'text' }])
    })
})

describe('the form’s values', () => {
    const fields = configFields(schema)

    it('starts a new trigger from the schema’s defaults', () => {
        expect(initialValues(fields)).toEqual({ team_id: '', state: '0', min_priority: '', include_drafts: false, labels: '', note: '' })
    })

    it('starts a saved trigger from exactly what it holds, without defaults', () => {
        expect(initialValues(fields, { team_id: 'ENG', min_priority: 2, labels: ['bug'] })).toEqual({
            team_id: 'ENG', state: '', min_priority: '2', include_drafts: false, labels: '["bug"]', note: '',
        })
    })

    it('blocks a required field left empty and a number that is not one', () => {
        expect(configProblems(fields, initialValues(fields, {}))).toEqual({ team_id: 'Team is required', state: 'state is required' })
        expect(configProblems(fields, { ...initialValues(fields), team_id: '  ', min_priority: 'high' })).toEqual({
            team_id: 'Team is required', min_priority: 'Lowest priority must be a number',
        })
        expect(configProblems(fields, { ...initialValues(fields), team_id: 'ENG' })).toEqual({})
    })

    it('sends what was filled, typed as the schema says, and leaves out what was not', () => {
        const values = { team_id: ' ENG ', state: '1', min_priority: '2', include_drafts: true, labels: '["bug", "p0"]', note: '' }
        expect(configFromValues(fields, values)).toEqual({ team_id: 'ENG', state: 'closed', min_priority: 2, include_drafts: true, labels: ['bug', 'p0'] })
        // An unticked optional checkbox says nothing; a list typed plainly stays the text it is.
        expect(configFromValues(fields, { ...initialValues(fields), team_id: 'ENG', labels: 'bug' })).toEqual({ team_id: 'ENG', state: 'open', labels: 'bug' })
    })

    it('sends an untouched saved trigger back as it was, so Harbor keeps it', () => {
        const saved = { team_id: 'ENG', state: 'closed', min_priority: 2, include_drafts: false, labels: ['bug'], legacy: 'kept' }
        expect(configFromValues(fields, initialValues(fields, saved), saved)).toEqual(saved)
        const bare = { team_id: 'ENG', state: 'open' }
        expect(configFromValues(fields, initialValues(fields, bare), bare)).toEqual(bare)
    })

    it('keeps an enum’s choice as the schema lists it, not as text', () => {
        const numbered = configFields({ properties: { interval: { enum: [5, 15, 60] } }, required: ['interval'] })
        expect(configFromValues(numbered, { interval: '1' })).toEqual({ interval: 15 })
        expect(initialValues(numbered, { interval: 60 })).toEqual({ interval: '2' })
    })
})

describe('what a row says', () => {
    it('shows Harbor’s refusal as it was worded, without the desktop’s IPC wrapper', () => {
        expect(refusalText(new Error('Issue created needs team_id'), 'Could not save')).toBe('Issue created needs team_id')
        expect(refusalText(new Error("Error invoking remote method 'spaces:updateSpaceConnection': SpacesRequestError: Issue created needs team_id"), 'Could not save'))
            .toBe('Issue created needs team_id')
        expect(refusalText('nope', 'Could not save')).toBe('Could not save')
    })

    it('names a connection’s state, and draws only an https logo', () => {
        expect(connectionStatusLabel({ status: 'pending', paused: false })).toBe('Waiting for authorisation')
        expect(connectionStatusLabel({ status: 'active', paused: false })).toBe('Active')
        expect(connectionStatusLabel({ status: 'active', paused: true })).toBe('Paused')
        expect(connectionStatusLabel({ status: 'failed', paused: true })).toBe('Needs reconnecting')
        expect(connectionLogo({ logo: 'https://logos.test/linear.svg' })).toBe('https://logos.test/linear.svg')
        expect(connectionLogo({ logo: 'http://logos.test/linear.svg' })).toBeUndefined()
        expect(connectionLogo(undefined)).toBeUndefined()
    })
})

// Tools (spec §8 Space connections, tools, 2026-12-01).
describe('what is said about agents using a connection', () => {
    it('names what an app offers: events and actions, actions alone, or events alone from a server that predates tools', () => {
        expect(appOffers({ triggersCount: 3, toolsCount: 12 })).toBe('3 kinds of event · 12 actions')
        expect(appOffers({ triggersCount: 1, toolsCount: 1 })).toBe('1 kind of event · 1 action')
        expect(appOffers({ triggersCount: 0, toolsCount: 31 })).toBe('31 actions, no events')
        expect(appOffers({ triggersCount: 3 })).toBe('3 kinds of event')
    })

    it('says what agents can do on a row only when they can do something', () => {
        expect(agentAccessSummary('off')).toBeUndefined()
        expect(agentAccessSummary('read')).toBe('Agents can read it')
        expect(agentAccessSummary('write')).toBe('Agents can read and, with approval, change it')
        expect(agentAccessSummary('write', false)).toBe('Agents can read and change it without asking')
        expect(agentAccessSummary('read', false)).toBe('Agents can read it')
    })

    it('reads how a call ended: a call that ran and was refused by the app is a failure, not a success', () => {
        expect(callState({ status: 'done', successful: true })).toBe('done')
        expect(callState({ status: 'done' })).toBe('done')
        expect(callState({ status: 'done', successful: false })).toBe('failed')
        expect(callState({ status: 'pending' })).toBe('waiting')
        expect(callState({ status: 'denied' })).toBe('denied')
    })

    it('gives up on an allowed action with no outcome after five minutes, as Harbor does', () => {
        const decidedAt = '2026-12-01T10:00:00.000Z'
        const at = (seconds: number) => Date.parse(decidedAt) + seconds * 1000
        expect(toolRunStalled({ decidedAt, updatedAt: decidedAt }, at(10))).toBe(false)
        expect(toolRunStalled({ decidedAt, updatedAt: decidedAt }, at(299))).toBe(false)
        expect(toolRunStalled({ decidedAt, updatedAt: decidedAt }, at(301))).toBe(true)
        // An approval with no decision time is timed from its last change.
        expect(toolRunStalled({ updatedAt: decidedAt }, at(301))).toBe(true)
    })

    it('shows an argument as it will be sent: text as it is, anything else as its JSON', () => {
        expect(argumentText('ENG')).toBe('ENG')
        expect(argumentText(2)).toBe('2')
        expect(argumentText(false)).toBe('false')
        expect(argumentText(null)).toBe('null')
        expect(argumentText(['bug', 'p1'])).toBe('["bug","p1"]')
        expect(argumentText({ id: 7 })).toBe('{"id":7}')
    })
})
