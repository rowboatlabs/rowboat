// A composer mention's attributes and its pill text, shared by the editor's
// node (composer-editor.ts) and the view that draws it (mention-view.tsx).

export type MentionKind = 'member' | 'space' | 'here' | 'rowboat'

export interface MentionAttrs {
    kind: MentionKind
    id: string | null
    label: string
}

/** The pill's text: `#Name` for a space reference, `@Name` for a person, `@here` / `@rowboat` for the fixed addresses. */
export function pillText(attrs: MentionAttrs): string {
    if (attrs.kind === 'space') return `#${attrs.label}`
    return `@${attrs.kind === 'member' ? attrs.label : attrs.kind}`
}
