import { mergeAttributes, Node } from '@tiptap/react'
import { ReactNodeViewRenderer, NodeViewWrapper } from '@tiptap/react'
import { CalendarClock, X } from 'lucide-react'
import { inlineTask } from '@x/shared'
import { IconButton } from '@/components/kit/button'
import { Spinner } from '@/components/kit/page'
import { Reveal } from '@/components/kit/reveal'

function formatDateTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

function TaskBlockView({ node, deleteNode }: { node: { attrs: Record<string, unknown> }; deleteNode: () => void }) {
  const raw = node.attrs.data as string
  let instruction = ''
  let scheduleLabel = ''
  let processing = false
  let lastRunAt = ''

  try {
    const parsed = inlineTask.InlineTaskBlockSchema.parse(JSON.parse(raw))
    instruction = parsed.instruction
    scheduleLabel = parsed['schedule-label'] ?? ''
    processing = parsed.processing ?? false
    lastRunAt = parsed.lastRunAt ?? ''
  } catch {
    // Fallback: show raw data
    instruction = raw
  }

  const lastRunLabel = lastRunAt ? formatDateTime(lastRunAt) : ''

  return (
    <NodeViewWrapper className="task-block-wrapper" data-type="task-block">
      <div data-reveal-host="" className="task-block-card">
        <Reveal asChild>
          <IconButton
            variant="destructive-ghost"
            size="sm"
            className="absolute top-1.5 right-1.5 [.rich-markdown-viewer_&]:hidden"
            onClick={deleteNode}
            label="Delete task block"
          >
            <X size={14} />
          </IconButton>
        </Reveal>
        <div className="task-block-content">
          <span className="task-block-instruction"><span className="task-block-prefix">@rowboat</span> {instruction}</span>
          {processing && (
            <span className="task-block-schedule">
              <Spinner size="xs" />
              processing…
            </span>
          )}
          {!processing && scheduleLabel && (
            <span className="task-block-schedule">
              <CalendarClock size={12} />
              {scheduleLabel}
              {lastRunLabel && <span className="task-block-last-run"> · last ran {lastRunLabel}</span>}
            </span>
          )}
        </div>
      </div>
    </NodeViewWrapper>
  )
}

export const TaskBlockExtension = Node.create({
  name: 'taskBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      data: {
        default: '{}',
      },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'pre',
        priority: 60,
        getAttrs(element) {
          const code = element.querySelector('code')
          if (!code) return false
          const cls = code.className || ''
          if (cls.includes('language-task') || cls.includes('language-tell-rowboat')) {
            return { data: code.textContent || '{}' }
          }
          return false
        },
      },
    ]
  },

  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'task-block' })]
  },

  addNodeView() {
    return ReactNodeViewRenderer(TaskBlockView)
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: { write: (text: string) => void; closeBlock: (node: unknown) => void }, node: { attrs: { data: string } }) {
          state.write('```task\n' + node.attrs.data + '\n```')
          state.closeBlock(node)
        },
        parse: {
          // handled by parseHTML
        },
      },
    }
  },
})
