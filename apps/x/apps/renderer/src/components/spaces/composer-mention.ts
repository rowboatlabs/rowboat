// A composer mention's attributes and its pill text, shared by the editor's
// node (composer-editor.ts) and the view that draws it (mention-view.tsx).

// What people see and type for the `#rowboat` address (2026-12-11, PR #1614):
// the name lives in @x/shared so the phone says the same (2026-12-12).
import { LOCAL_AGENT_HANDLE } from '@x/shared/dist/spaces.js'
export { LOCAL_AGENT_HANDLE }

export type MentionKind = 'member' | 'space' | 'here' | 'rowboat'

export interface MentionAttrs {
    kind: MentionKind
    id: string | null
    label: string
    /** A tag (2026-12-17): the member is named, not asked; serialized with `?tag` and starts no agent turn. */
    tag?: boolean
}

/** The pill's text: `#Name` for a space reference, `@Name` for a person, `@here` / `@rowboat-local` for the fixed addresses. */
export function pillText(attrs: MentionAttrs): string {
    if (attrs.kind === 'space') return `#${attrs.label}`
    if (attrs.kind === 'rowboat') return `@${LOCAL_AGENT_HANDLE}`
    return `@${attrs.kind === 'member' ? attrs.label : attrs.kind}`
}
