import type { Invocation, Message } from '@rowboat/spaces-protocol';
import type { SpacesClient } from './client.js';

// What a huddle needs of the org outside the talker's tools (2026-12-12): post
// the hand-off, ask the agent (in the huddle's thread, or a DM), and read its answer. The desktop reaches
// its org through IPC and the phone through its own SpacesClient, so the shared
// huddle code takes this, and each app hands it one (the phone: huddleSpacesOf).

export type HuddleMessageInput = {
    body: string;
    threadRoot?: string;
    session?: { title: string };
    agentOptions?: Record<string, Record<string, string | boolean>>;
};

export interface HuddleSpaces {
    postMessage(spaceId: string, input: HuddleMessageInput): Promise<{ message: Message; invocations?: Invocation[] }>;
    /** The huddle's card becomes its recap at hang-up, and goes when the call left nothing (2026-12-23, huddle-thread.ts). */
    editMessage(spaceId: string, messageId: string, body: string): Promise<unknown>;
    deleteMessage(spaceId: string, messageId: string): Promise<unknown>;
    openDirect(memberId: string): Promise<{ space: { id: string } }>;
    listThread(spaceId: string, rootMessageId: string): Promise<{ messages: Message[] }>;
    listInvocations(spaceId: string, threadRootId: string): Promise<Invocation[]>;
    cancelInvocation(invocationId: string): Promise<unknown>;
}

/** A huddle's view of a SpacesClient: everything it posts, it posts as the person. */
export function huddleSpacesOf(client: Pick<SpacesClient, 'postMessage' | 'editMessage' | 'deleteMessage' | 'openDirect' | 'listThread' | 'listInvocations' | 'cancelInvocation'>): HuddleSpaces {
    return {
        postMessage: (spaceId, input) => client.postMessage(spaceId, { ...input, actingMode: 'direct' }),
        editMessage: (spaceId, messageId, body) => client.editMessage(spaceId, messageId, { body, actingMode: 'direct' }),
        deleteMessage: (spaceId, messageId) => client.deleteMessage(spaceId, messageId, { actingMode: 'direct' }),
        openDirect: (memberId) => client.openDirect(memberId),
        listThread: (spaceId, rootMessageId) => client.listThread(spaceId, rootMessageId),
        listInvocations: (spaceId, threadRootId) => client.listInvocations(spaceId, threadRootId),
        cancelInvocation: (invocationId) => client.cancelInvocation(invocationId),
    };
}
