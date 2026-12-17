import type { spaces } from '@x/shared'
import * as shared from '@x/spaces-client/dist/huddle-briefing.js'
import type { HuddleSpaceApp } from '@x/spaces-client/dist/huddle-briefing.js'
import { isBot, kindInfo } from '@/lib/agent-kinds'

// Huddles phase 2 (2026-11-24, docs/huddles.md): what the talker knows when
// the call starts. The briefing is spaces-client's huddle-briefing.ts since
// 2026-12-12, shared with the phone; the desktop names its own agent kinds.

export { MANAGER_NAME, buildManagerBriefing, huddleKeyterms, huddleSpaceApps, type HuddleSpaceApp } from '@x/spaces-client/dist/huddle-briefing.js'

const kinds: shared.AgentKinds = { label: (kind) => kindInfo(kind).label, isBot }
type WithKinds<F extends (input: never) => unknown> = Omit<Parameters<F>[0], 'kinds'>

export const agentReach = (agent: Pick<spaces.Member, 'agentKind' | 'agentConnection' | 'agentInstance'>, spaceApps: readonly HuddleSpaceApp[] = []) => shared.agentReach(kinds, agent, spaceApps)
export const buildHuddleBriefing = (input: WithKinds<typeof shared.buildHuddleBriefing>) => shared.buildHuddleBriefing({ ...input, kinds })
export const huddleWindowAgents = (input: WithKinds<typeof shared.huddleWindowAgents>) => shared.huddleWindowAgents({ ...input, kinds })
export const huddleTeam = (input: WithKinds<typeof shared.huddleTeam>) => shared.huddleTeam({ ...input, kinds })
