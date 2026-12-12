import { useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'

// ↑ in an empty composer edits your last message (2026-12-11, spaces-ux
// plans/up-arrow-to-edit.md). Fixing a typo took the mouse: hover the row,
// open ⋯, pick Edit. In Slack, Discord, Linear and Telegram ↑ in an empty box
// is the muscle memory for it.
//
// The composer asks its pane for the message (`lastEditableOwn`), and the
// pane hands the row a request through this store, because the row owns its
// own edit box. A request names the pane it came from (`scope`): a thread's
// root is drawn in the stream and in the thread pane at once, and only the
// row in the pane where ↑ was pressed opens. `done` puts the focus back in
// that composer when the edit is saved or cancelled.

export interface EditRequest {
    scope: string
    messageId: string
    nonce: number
    done: () => void
}

let current: EditRequest | null = null
let nonce = 0
const listeners = new Set<() => void>()

/** Ask the row of `messageId` in `scope` to open its edit box. */
export function requestEdit(scope: string, messageId: string, done: () => void): void {
    current = { scope, messageId, nonce: ++nonce, done }
    for (const l of listeners) l()
}

/** The request meant for this row, if any; a new nonce is a new request. */
export function useEditRequest(scope: string | undefined, messageId: string): EditRequest | null {
    return useSyncExternalStore(
        (l) => { listeners.add(l); return () => { listeners.delete(l) } },
        () => (scope && current && current.scope === scope && current.messageId === messageId ? current : null),
    )
}

/** Forget the request: tests, and nothing else. */
export function resetEditRequests(): void {
    current = null
}

/**
 * The message ↑ edits: your newest message here that can be edited. Never
 * someone else's, a deleted one, one still sending or failed, a poll (polls
 * are immutable once posted), or a card (a task, an event, an approval, a
 * chart proposal), whose body Harbor wrote. Messages come oldest first.
 */
export function lastEditableOwn(messages: readonly spaces.Message[], self: string | undefined): spaces.Message | undefined {
    if (!self) return undefined
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]! as spaces.Message & { pending?: boolean; failed?: boolean }
        // A message imported from Slack keeps its Slack author's name and is not editable here.
        if (m.author.memberId !== self || m.author.slack || m.deletedAt || m.pending || m.failed) continue
        if (m.poll || m.task || m.calendarEntry || m.approval || m.chartProposal) continue
        return m
    }
    return undefined
}
