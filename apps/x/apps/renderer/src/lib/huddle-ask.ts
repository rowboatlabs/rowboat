import type { HuddleLine } from '@x/shared/dist/huddle.js'
import * as shared from '@x/spaces-client/dist/huddle-ask.js'
import type { HuddleAgentRef, HuddleQuestionThread } from '@x/spaces-client/dist/huddle-ask.js'
import { ipcHuddleSpaces } from '@/lib/huddle-spaces'

// Huddles phase 3 (2026-11-24, docs/huddles.md): a question about the code goes
// to the agent itself, in the background, while the call goes on. How it is
// asked and how the answer is read is spaces-client's huddle-ask.ts since
// 2026-12-12, shared with the phone; here it runs over the desktop's IPC.

export { HUDDLE_QUESTION_OPTION, WAITING_FOR_OK, huddleQuestionBody, huddleWarmBody, spokenDoing, type HuddleAgentRef, type HuddleQuestionThread } from '@x/spaces-client/dist/huddle-ask.js'

type ByOrg<T> = Omit<T, 'spaces'> & { orgId: string }
const on = <T extends { orgId: string }>({ orgId, ...rest }: T) => ({ ...rest, spaces: ipcHuddleSpaces(orgId) })

export const postHuddleQuestion = (input: { orgId: string; agent: HuddleAgentRef; question: string; lines?: readonly HuddleLine[]; thread?: HuddleQuestionThread; spaceId?: string }) => shared.postHuddleQuestion(on(input))
export const warmHuddleAgent = (input: { orgId: string; agent: HuddleAgentRef; spaceId?: string } | { orgId: string; agents: readonly HuddleAgentRef[]; spaceId: string }) => shared.warmHuddleAgent(on(input) as Parameters<typeof shared.warmHuddleAgent>[0])
export const waitForHuddleAnswer = (input: ByOrg<Parameters<typeof shared.waitForHuddleAnswer>[0]>) => shared.waitForHuddleAnswer(on(input))
export const stopHuddleQuestion = (input: ByOrg<Parameters<typeof shared.stopHuddleQuestion>[0]>) => shared.stopHuddleQuestion(on(input))
export const askAgent = (input: ByOrg<Parameters<typeof shared.askAgent>[0]>) => shared.askAgent(on(input))
