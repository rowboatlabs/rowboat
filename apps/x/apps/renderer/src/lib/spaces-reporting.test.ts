import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { reportingHere, reportsToAgentChoices, reportsToChoices, visitingFrom } from './spaces-reporting'

// Spaces that report to spaces (harbor spec §5, 2026-12-18): what a space's settings offer and label.

const space = (id: string, extra: Partial<spaces.Space> = {}): spaces.Space => ({
    id, name: id, createdAt: '2026-12-18T00:00:00.000Z', kind: 'shared', visibility: 'private', archived: false, graph: false, isDefault: false, ...extra,
})
const agent = (id: string, extra: Partial<spaces.Member> = {}): spaces.Member => ({ id, displayName: id, role: 'member', kind: 'agent', ...extra })
const own = { agentKind: 'rowboat', agentConnection: 'builtin' } as const

describe('reporting in a space’s settings', () => {
    const eng = space('eng', { agentId: 'eng-agent' })
    const socials = space('socials', { agentId: 'socials-agent', reportsTo: { spaceId: 'eng' } })
    const design = space('design', { reportsTo: { spaceId: 'socials' } })
    const all = [eng, socials, design, space('old', { archived: true }), space('dm', { kind: 'direct' }), space('ops')]

    it('offers the live shared spaces that would not make a loop', () => {
        expect(reportsToChoices(all, socials).map((s) => s.id)).toEqual(['eng', 'ops'])
        // Socials and Design report to Engineering, directly and through Socials: neither is offered to it.
        expect(reportsToChoices(all, eng).map((s) => s.id)).toEqual(['ops'])
    })

    it('lists the spaces that report to one', () => {
        expect(reportingHere(all, eng).map((s) => s.id)).toEqual(['socials'])
        expect(reportingHere(all, design)).toEqual([])
    })

    it('says where a visitor is from: a space’s own agent that is not this space’s', () => {
        expect(visitingFrom(agent('socials-agent', own), eng, all)).toBe(socials)
        expect(visitingFrom(agent('eng-agent', own), eng, all)).toBeUndefined()
        expect(visitingFrom(agent('ada'), eng, all)).toBeUndefined()
        // From a space this reader is not in.
        expect(visitingFrom(agent('other-agent', own), eng, all)).toBeNull()
    })

    it('offers team agents to report to, never a space’s own agent, a personal one or a connection', () => {
        const members = [agent('ada'), agent('eng-agent', own), agent('mine', { personal: true }), agent('gone', { deactivatedAt: '2026-12-18' }), agent('linear', { agentKind: 'connection', agentConnection: 'builtin' }), { ...agent('gagan'), kind: 'human' as const }]
        expect(reportsToAgentChoices(members).map((m) => m.id)).toEqual(['ada'])
    })
})
