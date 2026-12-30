import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { taskFromMessage } from './spaces-task-from-message'

// What Create task opens with (2026-12-30).

const agent = (id: string, displayName: string, more: Partial<spaces.Member> = {}) => ({ id, displayName, kind: 'agent', role: 'member', ...more }) as spaces.Member
const ada = agent('ada', 'Ada')
const nova = agent('nova', 'Nova')
const otherAda = agent('ada2', 'Ada')
const sam = { id: 'sam', displayName: 'Sam', kind: 'human', role: 'member' } as spaces.Member
const at = (m: spaces.Member, label = m.displayName) => `[@${label}](#member:${m.id})`
const from = (body: string, members = [ada, nova, otherAda, sam], roster = members) =>
    taskFromMessage({ id: 'M1', body }, { members, roster, selfMemberId: 'sam', names: new Map(roster.map((m) => [m.id, m.displayName])) })

describe('taskFromMessage', () => {
    it('gives the task to the one agent mentioned, by id and not by name, however often it is mentioned', () => {
        expect(from(`${at(otherAda)} check the retries, ${at(otherAda)}`).initial).toEqual({ source: 'M1', title: 'check the retries', assignee: 'ada2' })
    })
    it('leaves the choice to the person when it mentions two agents, or none', () => {
        const two = from(`${at(ada)} ${at(nova)} who can take this?`)
        expect(two.initial.assignee).toBeUndefined()
        expect(two.agents.map((a) => a.id)).toEqual(['ada', 'nova'])
        expect(from('@Ada please look').initial).toEqual({ source: 'M1', title: '@Ada please look' })
        expect(from(`${at(sam)} look`).agents).toEqual([])
    })
    it('names an agent that left, and never a namesake in its place', () => {
        const left = from(`${at(ada)} check`, [otherAda, sam], [ada, otherAda, sam])
        expect(left).toMatchObject({ agents: [], gone: ['Ada'] })
        expect(left.initial.assignee).toBeUndefined()
    })
    it('does not offer an agent only its owner may ask', () => {
        const personal = agent('mine', 'Codex', { personal: true, ownerId: 'quinn' })
        expect(from(`${at(personal)} look`, [personal, sam])).toMatchObject({ agents: [], gone: [] })
    })
    it('takes the first line of words, without files, images or addresses', () => {
        const file = `[secrets.env](https://org.test/s/S1/b/${'a'.repeat(64)}?name=secrets.env)`
        expect(from(`${file}\n![shot](https://x.test/i.png)\n\n**Check** [the report](https://x.test/r?token=1) with ${at(sam)}\nmore`).initial.title).toBe('Check the report with @Sam')
        expect(from(file).initial).toEqual({ source: 'M1' })
        expect(from('word '.repeat(80)).initial.title!.length).toBeLessThanOrEqual(120)
    })
})
