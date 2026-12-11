// A composer mention's attributes and its pill text, shared by the editor's
// node (composer-editor.ts) and the view that draws it (mention-view.tsx).

export type MentionKind = 'member' | 'space' | 'here' | 'rowboat'

export interface MentionAttrs {
    kind: MentionKind
    id: string | null
    label: string
}

/**
 * What people see and type for the `#rowboat` address: your own Rowboat on this
 * computer. Named apart from it so a member called "rowboat" is never mistaken
 * for it (2026-12-11, PR #1614); the wire token stays `[@rowboat](#rowboat)`.
 */
export const LOCAL_AGENT_HANDLE = 'rowboat-local'

/** The pill's text: `#Name` for a space reference, `@Name` for a person, `@here` / `@rowboat-local` for the fixed addresses. */
export function pillText(attrs: MentionAttrs): string {
    if (attrs.kind === 'space') return `#${attrs.label}`
    if (attrs.kind === 'rowboat') return `@${LOCAL_AGENT_HANDLE}`
    return `@${attrs.kind === 'member' ? attrs.label : attrs.kind}`
}
