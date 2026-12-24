// A composer mention's attributes and its pill text, shared by the editor's
// node (composer-editor.ts) and the view that draws it (mention-view.tsx).

// What people see and type for the `#rowboat` address (2026-12-11, PR #1614):
// the name lives in @x/shared so the phone says the same (2026-12-12).
import { LOCAL_AGENT_HANDLE, SERVER_AGENT_HANDLE } from '@x/shared/dist/spaces.js'
export { LOCAL_AGENT_HANDLE, SERVER_AGENT_HANDLE }

// `rowboat-server` (2026-12-25): the author's own agent run by the org, shown as plain `@rowboat`
// beside `@rowboat-local`, the one on their computer (harbor spec §8 Your Rowboat on the server).
export type MentionKind = 'member' | 'space' | 'here' | 'rowboat' | 'rowboat-server'

export interface MentionAttrs {
    kind: MentionKind
    id: string | null
    label: string
}

/** The pill's text: `#Name` for a space reference, `@Name` for a person, `@here` / `@rowboat-local` / `@rowboat` for the fixed addresses. */
export function pillText(attrs: MentionAttrs): string {
    if (attrs.kind === 'space') return `#${attrs.label}`
    if (attrs.kind === 'rowboat') return `@${LOCAL_AGENT_HANDLE}`
    if (attrs.kind === 'rowboat-server') return `@${SERVER_AGENT_HANDLE}`
    return `@${attrs.kind === 'member' ? attrs.label : attrs.kind}`
}
