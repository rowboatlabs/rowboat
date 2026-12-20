import type { HuddleSummary } from '@x/shared/dist/huddle.js'
import { postHuddle as post, type HuddleAgent } from '@x/spaces-client/dist/huddle-post.js'
import { ipcHuddleSpaces } from '@/lib/huddle-spaces'

// What a huddle leaves in the Space (docs/huddles.md): its recap. What is
// posted is spaces-client's huddle-post.ts since 2026-12-12, shared with the
// phone; this posts it through the desktop's IPC. The window that posts it
// closes at once, so nothing is noted in its stores (2026-12-19); the main
// window hears of the message as it does of any other.

export { huddleCarryOnBody, huddleMoreBody, huddleRootBody, huddleSessionTitle, type HuddleAgent } from '@x/spaces-client/dist/huddle-post.js'

/** Posts the huddle's recap as the root of its Session thread. Returns the root's id. */
export async function postHuddle(input: { orgId: string; spaceId: string; agent: HuddleAgent; summary: HuddleSummary }): Promise<string> {
    return (await post(ipcHuddleSpaces(input.orgId), input)).id
}
