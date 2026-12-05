import { describe, expect, it } from 'vitest'

import { commandUsage, completesOnPick } from './spaces-slash-commands'

// Optional arguments (2026-12-05, /task): a bare command runs instead of asking for usage.
describe('slash command arguments', () => {
    it('a command with a required argument completes on pick and asks for usage when bare', () => {
        const remind = { name: 'remind', args: '<when> <text>' }
        expect(completesOnPick(remind)).toBe(true)
        expect(commandUsage(remind, '')).toBe('Usage: /remind <when> <text>')
        expect(commandUsage(remind, '2h hi')).toBeNull()
    })
    it('a command with an optional argument runs on pick and runs bare', () => {
        const task = { name: 'task', args: '[title]', argsOptional: true }
        expect(completesOnPick(task)).toBe(false)
        expect(commandUsage(task, '')).toBeNull()
    })
    it('a command with no argument runs on pick', () => {
        expect(completesOnPick({ name: 'poll' })).toBe(false)
        expect(commandUsage({ name: 'poll' }, '')).toBeNull()
    })
})
