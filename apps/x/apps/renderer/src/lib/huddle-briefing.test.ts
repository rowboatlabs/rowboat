import { describe, expect, it } from 'vitest'
import { agentReach, buildHuddleBriefing, huddleSpaceApps } from './huddle-briefing'

// What the agent can reach (2026-12-03): no record says which apps an agent
// connected, so the voice is told what kind it is, whether it can have apps at
// all, and the Space's apps it may use.

describe('agentReach', () => {
    it('sends app requests to a Rowboat-hosted agent, which knows its own accounts', () => {
        for (const agent of [{ agentKind: 'hermes', agentConnection: 'plugin', agentInstance: 'vm_1' }, { agentKind: 'claude-code', agentConnection: 'maritime' }]) {
            const reach = agentReach(agent)
            expect(reach).toMatch(/hosted by Rowboat/)
            expect(reach).toMatch(/Gmail, Google Calendar, Slack/)
            expect(reach).toMatch(/ask the full agent; if it isn't connected, it will say so/)
        }
    })

    it('says plainly a local agent has no connected apps, and not to ask it', () => {
        const reach = agentReach({ agentKind: 'claude-code', agentConnection: 'local' })
        expect(reach).toMatch(/^You are Claude Code, running on your owner's computer/)
        expect(reach).toMatch(/say plainly it isn't connected to you; don't ask the full agent/)
    })

    it('lets an outside agent say for itself, and a self-hosted Hermes is not taken for a hosted one', () => {
        expect(agentReach({ agentKind: 'hermes', agentConnection: 'plugin' })).toMatch(/no apps connected through Rowboat; .* ask the full agent and it will say if it can't/)
    })

    it('adds the Space’s apps its agents may use, and only those', () => {
        const apps = huddleSpaceApps([
            { name: 'Linear – Eng', status: 'active', agentAccess: 'write' },
            { name: 'Gmail – Team', status: 'active', agentAccess: 'read' },
            { name: 'Notion', status: 'active', agentAccess: 'off' },
            { name: 'Slack', status: 'pending', agentAccess: 'read' },
        ] as never)
        expect(apps).toEqual([{ name: 'Linear – Eng', access: 'write' }, { name: 'Gmail – Team', access: 'read' }])
        expect(agentReach({ agentKind: 'claude-code', agentConnection: 'local' }, apps)).toMatch(/Apps connected to this Space that you may also use: Linear – Eng \(read and change\), Gmail – Team \(read\)\./)
    })
})

describe('buildHuddleBriefing', () => {
    it('says what the agent can reach, after who it is', () => {
        const briefing = buildHuddleBriefing({ agent: { id: 'A1', displayName: 'Hermes', agentKind: 'hermes', agentConnection: 'plugin', agentInstance: 'vm_1' } as never, roots: [], names: new Map() })
        expect(briefing).toMatch(/^Who you are: Hermes\.\n\nWhat you can reach: You are Hermes, hosted by Rowboat\./)
    })
})
