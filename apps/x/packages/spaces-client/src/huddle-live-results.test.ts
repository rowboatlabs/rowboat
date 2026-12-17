import { describe, expect, it } from 'vitest'
import { asksSomething, quickResult } from './huddle-live-results.js'

describe('quickResult', () => {
    it('says what a tool did to the list, or which question went out', () => {
        expect(quickResult({ id: '1', type: 'task_added', task: { id: 't1', kind: 'issue', title: 'Flaky CI', detail: '', quote: 'file the flaky CI', asked: true } }))
            .toBe('Added "Flaky CI" to the list as an issue.')
        expect(quickResult({ id: '2', type: 'task_edited', taskId: 't1', patch: { title: 'Fix flaky CI' } })).toBe('Changed it on the list: now "Fix flaky CI".')
        expect(quickResult({ id: '3', type: 'task_edited', taskId: 't1', patch: { kind: 'pr' } })).toBe('Changed it on the list to a PR.')
        expect(quickResult({ id: '4', type: 'task_removed', taskId: 't1' })).toBe('Took it off the list.')
        expect(quickResult({ id: '5', type: 'asked', question: 'Is CI green?' })).toMatch(/^Sent the coding agent the question "Is CI green\?"/)
        expect(quickResult({ id: '6', type: 'cancelled', questionId: 'q1' })).toBe('Stopped that check.')
    })

    it('leaves a lookup to the turn, whose words carry what it found', () => {
        expect(quickResult({ id: '7', type: 'lookup', label: 'Searched the space' })).toBeNull()
    })
})

describe('asksSomething', () => {
    it('is true for a question to them, anywhere in the reply', () => {
        expect(asksSomething('Added it. Should it be a PR or an issue?')).toBe(true)
        expect(asksSomething('Which repo? The web one or the app?')).toBe(true)
        expect(asksSomething('Added the login fix as a PR.')).toBe(false)
    })
})
