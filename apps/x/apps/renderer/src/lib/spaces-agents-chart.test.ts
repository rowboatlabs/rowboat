import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { agentsChart } from './spaces-agents-chart'

// The agents chart's model (2026-12-19): a box per space, its agents the rows, a line where a space reports to another.

const space = (id: string, extra: Partial<spaces.Space> = {}): spaces.Space => ({
    id, name: id, createdAt: '2026-12-19T00:00:00.000Z', kind: 'shared', visibility: 'private', archived: false, graph: false, isDefault: false, ...extra,
})
const agent = (id: string, extra: Partial<spaces.Member> = {}): spaces.Member => ({ id, displayName: id, role: 'member', kind: 'agent', ...extra })
const own = { agentKind: 'rowboat', agentConnection: 'builtin' } as const
const person = (id: string): spaces.Member => ({ id, displayName: id, role: 'member', kind: 'human' })

describe('the agents chart', () => {
    const engAgent = agent('eng-agent', own)
    const socialsAgent = agent('socials-agent', own)
    const designAgent = agent('design-agent', own)
    const ada = agent('ada')
    const finn = agent('finn')
    const lost = agent('lost')
    const eng = space('Engineering', { agentId: 'eng-agent' })
    const socials = space('Socials', { agentId: 'socials-agent', reportsTo: { spaceId: 'Engineering' } })
    const design = space('Design', { agentId: 'design-agent', reportsTo: { spaceId: 'Engineering', agent: 'ada' } })
    const ops = space('Ops', { dri: 'finn', autonomous: true })
    const all = [eng, socials, design, ops, space('Empty'), space('Old', { archived: true }), space('dm', { kind: 'direct' })]
    const rosters = new Map<string, spaces.Member[]>([
        // Both reporting agents are in Engineering, where their spaces report.
        ['Engineering', [person('me'), engAgent, ada, socialsAgent, designAgent]],
        ['Socials', [socialsAgent, finn]],
        ['Design', [designAgent]],
        // Socials' agent was added to Ops by hand.
        ['Ops', [finn, socialsAgent]],
        ['Empty', [person('me')]],
    ])
    const roster = [person('me'), engAgent, socialsAgent, designAgent, ada, finn, lost, agent('gone', { deactivatedAt: '2026-12-19' })]

    it('draws a line where a space reports to another, the largest first, and names who hears the reports', () => {
        const chart = agentsChart(all, rosters, roster)
        expect(chart.trees.map((p) => p.space.name)).toEqual(['Engineering'])
        const top = chart.trees[0]!
        expect(top.children.map((p) => p.space.name)).toEqual(['Design', 'Socials'])
        // The agents whose spaces report here are those spaces' boxes, not rows of this one.
        expect(top.agents.map((a) => [a.member.id, a.role, a.hears])).toEqual([['eng-agent', 'own', ['Socials']], ['ada', undefined, ['Design']]])
        expect(top.children[0]!.reportsTo).toMatchObject({ to: { id: 'ada' }, hidden: false })
        expect(top.children[1]!.reportsTo).toMatchObject({ to: { id: 'eng-agent' }, hidden: false })
        expect(top.children[1]!.agents.map((a) => a.member.id)).toEqual(['socials-agent', 'finn'])
    })

    it('lists a space with agents and no reporting on its own, its DRI first and an agent from another space said to be', () => {
        const chart = agentsChart(all, rosters, roster)
        expect(chart.alone.map((p) => p.space.name)).toEqual(['Ops'])
        expect(chart.alone[0]!.agents.map((a) => [a.member.id, a.role, a.from?.name])).toEqual([['finn', 'dri', undefined], ['socials-agent', undefined, 'Socials']])
    })

    it('says which other spaces the same agent is in', () => {
        const chart = agentsChart(all, rosters, roster)
        const finnIn = (pod: { agents: Array<{ member: spaces.Member; alsoIn: string[] }> }) => pod.agents.find((a) => a.member.id === 'finn')!.alsoIn
        expect(finnIn(chart.alone[0]!)).toEqual(['Socials'])
        expect(finnIn(chart.trees[0]!.children[1]!)).toEqual(['Ops'])
        expect(chart.trees[0]!.agents.find((a) => a.member.id === 'ada')!.alsoIn).toEqual([])
    })

    it('keeps every listed agent on the page: one in none of these spaces is elsewhere', () => {
        expect(agentsChart(all, rosters, roster).elsewhere.map((m) => m.id)).toEqual(['lost'])
    })

    it('a space that reports to one this member is not in says so, and stands on its own', () => {
        const chart = agentsChart([socials], new Map([['Socials', [socialsAgent]]]), [socialsAgent, engAgent])
        expect(chart.trees).toEqual([])
        expect(chart.alone[0]).toMatchObject({ space: { name: 'Socials' }, reportsTo: { hidden: true } })
        expect(chart.elsewhere.map((m) => m.id)).toEqual(['eng-agent'])
    })

    it('ends on a listing that holds a loop', () => {
        const a = space('A', { reportsTo: { spaceId: 'B' }, agentId: 'eng-agent' })
        const b = space('B', { reportsTo: { spaceId: 'A' } })
        const chart = agentsChart([a, b], new Map([['A', [engAgent]], ['B', []]]), [engAgent])
        expect(chart.trees.length + chart.alone.length).toBe(0)
        expect(chart.elsewhere.map((m) => m.id)).toEqual(['eng-agent'])
    })
})
