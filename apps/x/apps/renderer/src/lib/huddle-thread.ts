import { HuddleThread } from '@x/spaces-client/dist/huddle-thread.js'
import { ipcHuddleSpaces } from '@/lib/huddle-spaces'

// The huddle's one thread in its Space (spaces-client's huddle-thread.ts, 2026-12-23), over the desktop's IPC.
export { HuddleThread }

export function huddleThread(orgId: string, spaceId: string, agent: { id: string; name: string }): HuddleThread {
    return new HuddleThread(ipcHuddleSpaces(orgId), spaceId, agent)
}

/** The card's id for a backend turn, posting it the first time; none when it can't be posted, so the turn still runs. */
export async function cardRoot(card: HuddleThread | undefined): Promise<{ threadRoot?: string }> {
    if (!card) return {}
    const threadRoot = await card.root().catch(() => undefined)
    return threadRoot ? { threadRoot } : {}
}
