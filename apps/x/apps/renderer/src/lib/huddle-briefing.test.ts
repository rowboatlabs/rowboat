import { describe, expect, it } from 'vitest'
import { agentReach, buildHuddleBriefing, buildManagerBriefing, huddleSpaceApps, huddleTeam, huddleWindowAgents } from './huddle-briefing'
import { buildGroupBriefing } from '@x/spaces-client/dist/huddle-briefing.js'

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

    it('sends a question about a space agent’s own work to it first, alone or in a group, and no other agent’s (2026-12-22)', () => {
        const rule = 'ask the full agent (ask_agent) straight away, before agent_status, recent_messages, search_space'
        const members = [
            { id: 'S1', displayName: 'socials agent', kind: 'agent', ownerId: 'ME', agentKind: 'rowboat', agentConnection: 'builtin' },
            { id: 'C1', displayName: 'Codex', kind: 'agent', ownerId: 'ME', agentKind: 'codex', agentConnection: 'replicas' },
        ] as never
        const agents = huddleWindowAgents({ members, selfMemberId: 'ME', roots: [], spaceName: 'rowboat', label: (m) => m.displayName, departed: () => false })
        expect(agents.map((a) => a.briefing.includes(rule))).toEqual([true, false])
        const [, socials, codex] = buildGroupBriefing('rowboat', agents).split(/^## /m)
        expect(socials).toContain(rule)
        expect(codex).not.toContain(rule)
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
        const briefing = buildHuddleBriefing({ agent: { id: 'A1', displayName: 'Hermes', agentKind: 'hermes', agentConnection: 'plugin', agentInstance: 'vm_1' } as never, roots: [], spaceName: 'engineering' })
        // Where the call is comes right after who it is (2026-12-19), with the token a thread for it starts with.
        expect(briefing).toMatch(/^Who you are: Hermes\.\n\nWhere you are: the Space "engineering"\./)
        expect(briefing).toContain('[@Hermes](#member:A1)')
        expect(briefing).toContain('\n\nWhat you can reach: You are Hermes, hosted by Rowboat.')
    })
})

// The manager's team (exp/huddle-manager, 2026-12-10): cloud agents the person may invoke, their own first.
describe('huddleTeam', () => {
    const agent = (id: string, extra: object) => ({ id, displayName: id, kind: 'agent', ...extra }) as never
    it('keeps cloud agents you may ask, yours first, and leaves out local ones, connections and others\' personal agents', () => {
        const members = [
            agent('shared-qa', { agentConnection: 'maritime', agentKind: 'hermes', ownerId: 'P2', title: 'Tests the app' }),
            agent('mine-cloud', { agentConnection: 'replicas', agentKind: 'claude-code', ownerId: 'ME', personal: true }),
            agent('mine-local', { agentConnection: 'local', agentKind: 'claude-code', ownerId: 'ME' }),
            agent('their-personal', { agentConnection: 'maritime', agentKind: 'hermes', ownerId: 'P2', personal: true }),
            agent('discord', { agentConnection: 'composio', agentKind: 'connection' }),
            agent('space-agent', { agentConnection: 'builtin', agentKind: 'rowboat' }),
            { id: 'P2', displayName: 'Arjun', kind: 'human' } as never,
        ]
        const team = huddleTeam({ members, selfMemberId: 'ME', label: (m) => m.displayName, departed: () => false })
        expect(team.map((m) => m.id)).toEqual(['mine-cloud', 'shared-qa'])
        expect(team[0]).toMatchObject({ mine: true })
        expect(team[1]!.about).toMatch(/^Tests the app \(/)
        const briefing = buildManagerBriefing({ team, roots: [], spaceName: 'engineering' })
        expect(briefing).toMatch(/Your team[^\n]*\n- mine-cloud \(theirs\): [\s\S]*- shared-qa: Tests the app/)
        // Each agent's mention token, so a thread can be handed to it (2026-12-19).
        expect(briefing).toContain('Where you are: the Space "engineering".')
        expect(briefing).toContain('Mention token: [@shared-qa](#member:shared-qa)')
    })
})

describe('huddleWindowAgents', () => {
    const agent = (id: string, extra: object) => ({ id, displayName: id, kind: 'agent', ...extra }) as never
    it('leaves out apps connected to the space, even the ones you connected (2026-12-21)', () => {
        const members = [
            agent('mine-cloud', { agentConnection: 'replicas', agentKind: 'claude-code', ownerId: 'ME' }),
            agent('my-browser', { agentConnection: 'composio', agentKind: 'connection', ownerId: 'ME' }),
            agent('their-linear', { agentConnection: 'composio', agentKind: 'connection', ownerId: 'P2' }),
            agent('shared-qa', { agentConnection: 'maritime', agentKind: 'hermes', ownerId: 'P2' }),
            { id: 'P2', displayName: 'Arjun', kind: 'human' } as never,
        ]
        const agents = huddleWindowAgents({ members, selfMemberId: 'ME', roots: [], spaceName: 'engineering', label: (m) => m.displayName, departed: () => false })
        expect(agents.map((a) => a.id)).toEqual(['mine-cloud', 'shared-qa'])
    })
})
