import { describe, expect, it } from 'vitest'
import { asksSomething, quickResult } from './huddle-live-results.js'

describe('quickResult', () => {
    it('says which question went out, or that one was stopped', () => {
        expect(quickResult({ id: '5', type: 'asked', question: 'Is CI green?' })).toMatch(/^Sent the coding agent the question "Is CI green\?"/)
        // In a group (2026-12-23): Mimi asking the full Mimi is Mimi looking into it; asking another one is asking.
        const nameOf = (id: string) => ({ M: 'mimi', P: 'pearl' })[id]
        const own = quickResult({ id: '9', type: 'asked', question: 'Is CI green?', agentId: 'M' }, nameOf, 'M')
        expect(own).toMatch(/^You are looking into "Is CI green\?" yourself/)
        expect(own).not.toContain('mimi')
        expect(quickResult({ id: '9', type: 'asked', question: 'Is CI green?', agentId: 'P' }, nameOf, 'M')).toMatch(/^Sent pearl the question/)
        expect(quickResult({ id: '6', type: 'cancelled', questionId: 'q1' })).toBe('Stopped that check.')
    })

    // 2026-12-19: what was posted or made is the turn's to say, with where it went.
    it('leaves what the call did in the Space to the turn', () => {
        expect(quickResult({ id: '8', type: 'did', tool: 'post_message', label: 'Posted a message: Fix the login bug', quote: 'start a thread for the login bug' })).toBeNull()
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
