import { isHuddleReadyReply } from '@x/spaces-client/dist/huddle-ask.js'

// An agent's "Ready." to a huddle starting is hidden (huddle-message.ts), so it
// must not count as unread or pop up either (2026-12-20). The badge and the
// in-app card both ask about the same reply: its thread is read once.

const roots = new Map<string, Promise<string>>()

export function isReadyToHuddle(orgId: string, spaceId: string, threadRootId: string, body: string): Promise<boolean> {
    return isHuddleReadyReply(body, () => {
        const key = `${orgId}/${spaceId}/${threadRootId}`
        let root = roots.get(key)
        if (!root) {
            root = window.ipc.invoke('spaces:listThread', { orgId, spaceId, rootMessageId: threadRootId, limit: 1 }).then((page) => page.root.body)
            roots.set(key, root)
            root.catch(() => roots.delete(key))
        }
        return root
    })
}
