import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react'
import { AgentOptionsCaret } from '@/components/spaces/agent-chip'
import { pillText, type MentionAttrs } from '@/components/spaces/composer-mention'

// How the composer draws a mention (2026-12-05): the pill, and beside an
// agent's, the caret that opens its options (agent-chip.tsx). The caret draws
// nothing for anyone else, and outside the composer (the edit box), so there
// the pill is the same as the markup composer-editor.ts renders.
export function MentionView({ node, editor }: ReactNodeViewProps) {
    const attrs = node.attrs as MentionAttrs
    return (
        <NodeViewWrapper as="span" className="composer-mention-chip" contentEditable={false}>
            <span
                className="composer-mention"
                data-mention={attrs.kind}
                data-id={attrs.id ?? ''}
                data-label={pillText(attrs).slice(1)}
                {...(attrs.tag ? { 'data-tag': '', title: 'Tagged: named, not asked to act' } : {})}
            >
                {pillText(attrs)}
            </span>
            {/* A tag asks nothing (2026-12-17), so it has no options to pick. */}
            {attrs.kind === 'member' && attrs.id && !attrs.tag ? <AgentOptionsCaret agentId={attrs.id} onDone={() => editor.commands.focus()} /> : null}
        </NodeViewWrapper>
    )
}
