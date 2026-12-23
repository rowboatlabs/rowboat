import type { HuddleSpaces } from '@x/spaces-client/dist/huddle-spaces.js'
import { invokeSpace } from '@/lib/spaces-invoke'

// The shared huddle code's view of one org (spaces-client's huddle-spaces.ts,
// 2026-12-12), over the desktop's IPC. Posting goes through invokeSpace, so it
// is refused in a space the person can no longer post in, as any post is.
export function ipcHuddleSpaces(orgId: string): HuddleSpaces {
    return {
        postMessage: (spaceId, input) => invokeSpace('spaces:postMessage', { orgId, spaceId, ...input }),
        editMessage: (spaceId, messageId, body) => window.ipc.invoke('spaces:editMessage', { orgId, spaceId, messageId, body }),
        deleteMessage: (spaceId, messageId) => window.ipc.invoke('spaces:deleteMessage', { orgId, spaceId, messageId }),
        openDirect: (memberId) => window.ipc.invoke('spaces:openDirect', { orgId, memberId }),
        listThread: (spaceId, rootMessageId) => window.ipc.invoke('spaces:listThread', { orgId, spaceId, rootMessageId }),
        listInvocations: async (spaceId, threadRootId) => (await window.ipc.invoke('spaces:listInvocations', { orgId, spaceId, threadRootId })).invocations,
        cancelInvocation: (invocationId) => window.ipc.invoke('spaces:cancelInvocation', { orgId, invocationId }),
    }
}
