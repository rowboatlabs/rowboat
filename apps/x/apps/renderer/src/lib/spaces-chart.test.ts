import { describe, expect, it } from 'vitest'
import { canBeDri, chartLine, memberWork } from './spaces-chart'
import { MEMBERS, member, memberMap, sampleChart } from './spaces-chart-fixtures.test-util'

// What the chart says (2026-12-02, autonomous spaces).

describe('the chart', () => {
    it('counts its spaces, and the people and agents in them once each', () => {
        expect(chartLine(sampleChart(), memberMap())).toBe('2 autonomous spaces · 2 people · 2 agents')
    })

    it('says what a member has in hand: the task, a count of ones not started, or Idle', () => {
        expect(memberWork({ liveTasks: 0 })).toEqual({ text: 'Idle', more: 0 })
        expect(memberWork({ liveTasks: 3, current: { taskId: 't', title: 'Ship it', status: 'in_progress' } })).toEqual({ status: 'in_progress', text: 'Ship it', more: 2 })
        expect(memberWork({ liveTasks: 2, current: { taskId: 't', title: 'Ship it', status: 'open' } })).toEqual({ status: 'open', text: '2 open tasks', more: 0 })
    })

    it('a DRI is a team agent: never a person, a personal agent, a connection or Ro', () => {
        const by = memberMap()
        expect(canBeDri(by.get('scout')!)).toBe(true)
        expect(canBeDri(by.get('arjun')!)).toBe(false)
        expect(canBeDri(by.get('helper')!)).toBe(false)
        expect(canBeDri(member('ro', { kind: 'agent', agentKind: 'jev' }))).toBe(false)
        expect(canBeDri(member('gh', { kind: 'agent', agentKind: 'connection' }))).toBe(false)
        expect(MEMBERS.filter(canBeDri).map((m) => m.id)).toEqual(['scout', 'ada'])
    })
})
