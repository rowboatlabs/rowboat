import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Bot, CalendarDays, Check, ChevronDown, FileText, Mail, ListPlus, MessageCircle, Plus, RotateCcw, Sparkles, Square, Trash2, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { toast } from '@/components/kit/toast'
import { Button, IconButton, RowButton, TextButton } from '@/components/kit/button'
import { Checkbox, Input, Radio } from '@/components/kit/input'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { splitTodoSource, todoSourceKind, todoTokenSuffix, type TodoSourceKind, type TodoBlock, type TodoChatBubble, type TodoEventType, type TodoItem, type TodoLink, type TodoList } from '@x/shared/dist/todo.js'
import type { HomeThread } from '@x/shared/dist/home-threads.js'
import { LoadingState, Page, PageColumn, Spinner } from '@/components/kit/page'
import { sayFailed } from '@/lib/say-failed'
import { Reveal } from '@/components/kit/reveal'
import { Keys } from '@/components/keys'
import { localDay, whenLabel, withoutTokens } from '@/lib/todo-meta'
import { Segmented } from '@/components/kit/segmented'
import { cycleView, isOverdue, isSnoozed, nextResurface, TODO_VIEWS, viewCounts, viewKeepsFileOrder, viewOf, viewRows, type TodoViewId } from '@/lib/todo-views'
import { SnoozePicker } from '@/components/email-snooze-picker'
import { snoozeValue } from '@/lib/todo-snooze'
import { KeyCommandPalette } from '@/components/email-command-palette'
import { ShortcutSheetDialog } from '@/components/email-shortcuts-dialog'
import { keyEvents } from '@/lib/email-commands'
import { createPendingThreadActions, UNDO_WINDOW_MS } from '@/lib/email-undo'
import { isMac, isShortcut } from '@/lib/shortcuts'
import { TODO_COMMAND_GROUPS, todoCommands, type TodoCommand } from '@/lib/todo-commands'
import { TODO_SHORTCUT_CATEGORIES, todoShortcuts } from '@/lib/todo-shortcuts'
import { QuickAddPreview } from '@/components/todo-quick-add'
import { parseQuickAdd, TODO_ADDED_EVENT } from '@/lib/todo-quick-add'
import { applyMove, cursorAfterRemoval, cursorRows, findItem, moveOneStep, placementOf, stepCursor, withChecked, withoutItem, withSnooze, type MoveOp } from '@/lib/todo-triage'

// ---------------------------------------------------------------------------
// The home to-do list — one rolling ~/.rowboat/todo.md shared with @rowboat.
// The file is the truth: items, receipts (agent outcomes as indented "→"
// lines), checked state. This view is a lens over it plus ephemeral overlays
// (working spinners) from todo:events. Tagging @rowboat in a line delegates
// it; the agent's receipt lands under the item when the run finishes.
// ---------------------------------------------------------------------------

type TodoViewProps = {
  onOpenNote: (path: string) => void
  /** Bind the chat dock to an item's session — the full thread view. */
  onOpenInChat: (sessionId: string) => void
  /** Focus the page-bottom composer — the "c" shortcut's landing spot. */
  onFocusComposer?: () => void
  /** The real assistant composer, mounted by App (full features, submits
   * through the app's chat machinery). Falls back to a basic input. */
  composer?: React.ReactNode
  /** Route a ＋/reply affordance into the composer with a destination chip. */
  onComposeTodo?: (target: ComposeTarget) => void
  /** The composer's current destination (from App) — drives the spotlight
   * connecting the source row to the composer while a reply is composed. */
  composeTarget?: ComposeTarget | null
  /** The composer's live model pick (model + paired effort) — run/retry
   * chips and inline comments honor it, same as composer-born runs. */
  getRunModel?: () => { provider: string; model: string; effort?: 'low' | 'medium' | 'high' } | undefined
  /** A code strip's door: the Code section (diffs, terminal, worktree),
   * focused on the session. Falls back to the chat dock when absent. */
  onOpenCodeSession?: (sessionId: string) => void
  /** The thread the user is ATTENDING right now (the live call's
   * conversation). It earns no Deck strip and no counts — the Deck is for
   * unattended work; without this, the operator channel's own turns pop a
   * strip in and out on every utterance, bouncing the whole page. */
  attendedSessionId?: string | null
  /** The app's own ⌘K search: Home's ⌘K lists the to-do commands, with this as one of them. */
  onOpenAppSearch?: () => void
  /** A source chip: the email thread or meeting an item came from (sprint
   * T6). Without it, a path opens as a note and a URL in the browser. */
  onOpenSource?: (source: TodoLink) => void
}

type ComposeTarget =
  | { kind: 'todo'; prefill?: string }
  | { kind: 'sub'; parentKey: string; parentText: string; prefill?: string }
  | { kind: 'comment'; key: string; itemText: string; quote?: string }
  | { kind: 'chatReply'; sessionId: string; title: string; quote?: string }

const ROWBOAT_MENTION_RE = /(^|\s)@rowboat\b/i
// Notion-idiom chrome: 4px-radius chips, ink-alpha hovers, ≤100ms color
// transitions, hierarchy by alpha not size. Rows carry NO borders — hover
// backgrounds and whitespace do the separating.
const CHIP = 'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-xs font-medium leading-4'
// What an empty tab says (2026-12-22, sprint T5).
const EMPTY_VIEW: Record<Exclude<TodoViewId, 'all'>, string> = {
  today: 'Nothing due today. Add one below — it is due today — or type “tomorrow”, “fri 3pm” in any to-do.',
  upcoming: 'Nothing scheduled. A to-do with a later day, or snoozed, waits here.',
  someday: 'Every to-do has a day. Ones without a date wait here.',
  done: 'Nothing checked off yet. Done & dismissed holds the archive.',
}

/** A line typed on Today with no day of its own is due today. Core reads
 * the trailing tokens in any order, so the token can go last. */
function withDueToday(line: string): string {
  return /(^|\s)due:\S+/.test(line) ? line : `${line} due:${localDay(new Date())}`
}
const CALLOUT_KEY = 'todo.firstReceiptCalloutDone'
// One undo toast at a time: a newer action replaces the older one's.
const TODO_UNDO_TOAST_ID = 'todo-undo'

function mentionsRowboat(text: string): boolean {
  return ROWBOAT_MENTION_RE.test(text)
}

// True when a keyboard event originated in a text-entry context, so
// single-letter shortcuts must stay inert (email-view's convention).
// A checkbox or radio takes no text (2026-12-22, sprint T3): after a click
// on a row's checkbox, j/k and x still work.
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset'])

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (el instanceof HTMLInputElement && NON_TEXT_INPUTS.has(el.type)) return false
  return Boolean(
    el
    && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable),
  )
}

// ---------------------------------------------------------------------------
// @rowboat autocomplete — shared by every composer (main, reply, sub-task).
// A trailing "@" or partial "@row…" offers the completion; Tab or click
// completes it. Chat-app muscle memory, everywhere text is typed.
// ---------------------------------------------------------------------------

function useMention(text: string, setText: (t: string) => void) {
  const match = /(^|\s)@(r(o(w(b(o(a(t?)?)?)?)?)?)?)?$/i.exec(text)
  const show = match !== null && !/(^|\s)@rowboat$/i.test(text)
  const complete = () => {
    if (!match) return
    setText(`${text.slice(0, match.index)}${match[1]}@rowboat `)
  }
  return { show, complete }
}

// Real tooltips for icon-only buttons (native title is too slow to teach).
function IconTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

function MentionPopup({ onPick }: { onPick: () => void }) {
  return (
    <Card variant="floating" size="none" className="absolute bottom-full left-3 z-10 mb-1.5 p-1">
      <RowButton
        onMouseDown={(e) => { e.preventDefault(); onPick() }}
        className="flex items-center gap-2 px-3 py-1.5 text-base"
      >
        <Bot className="size-3.5 text-primary" />
        <span className="font-medium">@rowboat</span>
        <span className="text-sm text-muted-foreground">hand this off — Tab</span>
      </RowButton>
    </Card>
  )
}

/** Due, snooze and priority, read from the line's tokens. */
function ItemMetaChips({ item }: { item: TodoItem }) {
  const now = new Date()
  const overdue = isOverdue(item, now)
  return (
    <>
      {item.priority && (
        <span className={`${CHIP} ml-2 ${item.priority === 1 ? 'text-destructive' : item.priority === 2 ? 'text-warning' : 'text-muted-foreground'}`} title={`Priority ${item.priority}`}>
          !{item.priority}
        </span>
      )}
      {item.due && (
        <span
          className={`${CHIP} ml-2 ${overdue ? 'text-destructive' : 'text-muted-foreground'}`}
          title={`Due ${item.due}`}
        >
          {overdue ? 'Overdue · ' : ''}{whenLabel(item.due, now)}
        </span>
      )}
      {item.snoozeUntil && isSnoozed(item, now) && (
        <span className={`${CHIP} ml-2 text-muted-foreground`} title={`Snoozed until ${item.snoozeUntil}`}>
          Snoozed · {whenLabel(item.snoozeUntil, now)}
        </span>
      )}
    </>
  )
}

// Where a planner item came from (2026-12-22, sprint T6): a chip on its row
// that opens the email thread, the meeting or the note.
const SOURCE_ICON: Record<TodoSourceKind, typeof Mail> = { email: Mail, meeting: CalendarDays, note: FileText, web: ArrowUpRight }
const SOURCE_PREFIX: Record<TodoSourceKind, string> = { email: 'From email', meeting: 'From meeting', note: 'From note', web: 'From' }

export function SourceChip({ source, onOpen }: { source: TodoLink; onOpen: (source: TodoLink) => void }) {
  const kind = todoSourceKind(source)
  const Icon = SOURCE_ICON[kind]
  const label = `${SOURCE_PREFIX[kind]}: ${source.label}`
  return (
    <Button
      variant="ghost"
      size="xs"
      aria-label={label}
      tooltip={`${label} — open it`}
      onClick={(e) => { e.stopPropagation(); onOpen(source) }}
      onKeyDown={(e) => e.stopPropagation()}
      className="ml-2 h-5 max-w-64 px-1.5 align-middle font-normal text-muted-foreground"
    >
      <Icon className="size-3 shrink-0" />
      <span className="truncate">{source.label}</span>
    </Button>
  )
}

function openLink(link: TodoLink, onOpenNote: (path: string) => void) {
  if (link.url) window.open(link.url, '_blank')
  else if (link.path) onOpenNote(link.path)
}

// Render @rowboat mentions as chips, [label](target) links as buttons, and
// light inline markdown (**bold**, `code`) inside a read-only text row.
function TextWithMentions({ text, onOpenLink }: { text: string; onOpenLink?: (link: TodoLink) => void }) {
  const parts = text.split(/(@rowboat|\[[^\]]+\]\([^)]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`)/i)
  return (
    <>
      {parts.map((part, i) => {
        if (/^@rowboat$/i.test(part)) {
          return (
            <span key={i} className="inline-flex items-center gap-0.5 rounded-xs bg-selected px-1 text-primary">
              <Bot className="size-3" />
              rowboat
            </span>
          )
        }
        const bold = /^\*\*([^*\n]+)\*\*$/.exec(part)
        if (bold) return <strong key={i}>{bold[1]}</strong>
        const code = /^`([^`\n]+)`$/.exec(part)
        if (code) {
          return <code key={i} className="rounded-xs bg-muted px-1 font-mono text-[0.92em]">{code[1]}</code>
        }
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
        if (link) {
          const target = link[2]
          const parsed: TodoLink = /^[a-z][a-z0-9+.-]*:\/\//i.test(target)
            ? { label: link[1], url: target }
            : { label: link[1], path: target }
          return (
            <TextButton
              key={i}
              variant="link"
              onClick={(e) => { e.stopPropagation(); onOpenLink?.(parsed) }}
              className="mx-0.5 inline-flex items-center gap-0.5 text-sm"
            >
              <ArrowUpRight className="size-3" /> {link[1]}
            </TextButton>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

// The agent references files with ```filepath fences (one path per line) —
// render those as clickable file chips, any other fence as a code block,
// and the text between through TextWithMentions.
function BubbleText({ text, onOpenNote }: { text: string; onOpenNote: (path: string) => void }) {
  const fence = /```([\w-]*)[ \t]*\n?([\s\S]*?)```/g
  const nodes: React.ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  const pushText = (seg: string) => {
    const trimmed = seg.replace(/^\n/, '').replace(/\n$/, '')
    if (trimmed) nodes.push(<TextWithMentions key={k++} text={trimmed} onOpenLink={(l) => openLink(l, onOpenNote)} />)
  }
  while ((m = fence.exec(text)) !== null) {
    if (m.index > last) pushText(text.slice(last, m.index))
    const lang = (m[1] ?? '').toLowerCase()
    const body = m[2].replace(/\n$/, '')
    if (lang === 'filepath') {
      const paths = body.split('\n').map((s) => s.trim()).filter(Boolean)
      nodes.push(
        <span key={k++} className="my-1 flex flex-wrap gap-1.5">
          {paths.map((p, j) => (
            <Button
              key={j}
              variant="outline"
              size="xs"
              tooltip={p}
              onClick={() => onOpenNote(p)}
            >
              <FileText /> {p.split('/').pop()}
            </Button>
          ))}
        </span>,
      )
    } else {
      nodes.push(
        <pre key={k++} className="my-1 overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-sm leading-relaxed">
          {body}
        </pre>,
      )
    }
    last = m.index + m[0].length
  }
  if (last < text.length) pushText(text.slice(last))
  return <>{nodes}</>
}

// ---------------------------------------------------------------------------
// Receipt rows — the durable record of what @rowboat did
// ---------------------------------------------------------------------------

function ReceiptRow({ item, onOpenNote, onRetry, onOpenThread }: {
  item: TodoItem
  onOpenNote: (path: string) => void
  onRetry: () => void
  /** Opens the inline comment box (questions are answered right there). */
  onOpenThread: () => void
}) {
  if (item.receipts.length === 0) return null
  return (
    <div className="mt-0.5 flex flex-col gap-0.5">
      {item.receipts.map((r, i) => {
        if (r.kind === 'question') {
          return (
            <TextButton
              key={i}
              variant="inherit"
              onClick={onOpenThread}
              tooltip="Answer in the thread"
              className="flex items-baseline gap-1.5 text-left text-sm"
            >
              <span className="select-none text-ink-faint">↳</span>
              <span className="text-warning"><span className="font-medium">needs you:</span> {r.text}</span>
            </TextButton>
          )
        }
        if (r.kind === 'error') {
          return (
            <div key={i} className="flex items-baseline gap-1.5 text-sm text-destructive">
              <span className="select-none text-ink-faint">↳</span>
              <span className="min-w-0 flex-1 truncate" title={r.text}>failed: {r.text}</span>
              <TextButton variant="inherit" onClick={onRetry} className="shrink-0 font-medium">
                retry
              </TextButton>
            </div>
          )
        }
        return (
          <div key={i} className="flex flex-wrap items-baseline gap-1.5 text-sm text-muted-foreground">
            <span className="select-none text-ink-faint">↳</span>
            {r.links.map((l, j) => (
              <TextButton
                key={j}
                variant="link"
                onClick={() => openLink(l, onOpenNote)}
                className="font-medium"
              >
                {l.label}
              </TextButton>
            ))}
            {r.text && <span className="min-w-0">{r.text}</span>}
          </div>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------
// One item row — checkbox, editable text, chips, receipts, dismiss
// ---------------------------------------------------------------------------

function SubComposer({ onSubmit, onCancel, onHandoff }: {
  onSubmit: (text: string) => void
  onCancel: () => void
  onHandoff?: (text: string) => void
}) {
  const [text, setText] = useState('')
  const mention = useMention(text, setText)
  useEffect(() => {
    if (onHandoff && mentionsRowboat(text)) {
      onHandoff(text)
      setText('')
    }
  }, [text, onHandoff])
  return (
    // Exception (kit/card): the add-a-step field's own dashed frame around a bare input.
    <div className="relative mt-1 flex items-center gap-2 rounded-lg border border-dashed border-border px-2.5 py-1.5">
      {mention.show && <MentionPopup onPick={mention.complete} />}
      <ListPlus className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        variant="bare"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Tab' && mention.show) { e.preventDefault(); mention.complete(); return }
          if (e.key === 'Enter' && text.trim()) {
            e.preventDefault()
            onSubmit(text.trim())
            // Stay open, like the main add-row: Enter lands the step and
            // the cursor is already on the next one. Escape closes.
            setText('')
          }
          if (e.key === 'Enter' && !text.trim()) onCancel()
          if (e.key === 'Escape') onCancel()
        }}
        placeholder="Add a step… mention @rowboat to hand it off"
        className="min-w-0 flex-1 text-sm"
      />
    </div>
  )
}

function CommentComposer({ onSend, onCancel }: {
  onSend: (message: string) => void
  onCancel: () => void
}) {
  const [message, setMessage] = useState('')
  const mention = useMention(message, setMessage)
  return (
    // Exception (kit/card): a comment composer's frame around a bare input.
    <div className="relative mt-1.5 flex items-center gap-2 rounded-lg border border-transparent bg-muted px-2.5 py-1.5 focus-within:border-border">
      {mention.show && <MentionPopup onPick={mention.complete} />}
      <MessageCircle className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        variant="bare"
        autoFocus
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Tab' && mention.show) { e.preventDefault(); mention.complete(); return }
          if (e.key === 'Enter' && message.trim()) {
            e.preventDefault()
            onSend(message.trim())
          }
          if (e.key === 'Escape') onCancel()
        }}
        placeholder="Tell @rowboat something about this…"
        className="min-w-0 flex-1 text-sm"
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// The conversation under an item — WhatsApp-style bubbles derived from the
// item's session: yours on the right, @rowboat's on the left with its
// artifact links. Long threads cap here and continue in the chat dock.
// ---------------------------------------------------------------------------

const MAX_BUBBLES = 6

function Bubble({ b, onOpenNote, onRetry }: {
  b: TodoChatBubble
  onOpenNote: (path: string) => void
  onRetry?: () => void
}) {
  // Flat message rows, stream-style: avatar + name, no chat bubbles.
  const isUser = b.role === 'user'
  return (
    <div className="flex gap-2">
      <span
        className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-md text-2xs font-bold ${
          isUser ? 'bg-muted text-muted-foreground' : 'bg-primary text-primary-foreground'
        }`}
      >
        {isUser ? 'A' : 'R'}
      </span>
      <div
        className={`min-w-0 whitespace-pre-wrap text-sm ${
          b.kind === 'error'
            ? 'text-destructive'
            : 'text-foreground'
        }`}
      >
        <span className="mr-1.5 text-sm font-bold">{isUser ? 'you' : 'rowboat'}</span>
        {b.kind === 'error' ? `failed: ${b.text}` : <BubbleText text={b.text} onOpenNote={onOpenNote} />}
        {b.kind === 'error' && onRetry && (
          <Button
            variant="destructive-ghost"
            size="xs"
            onClick={onRetry}
            className="ml-2"
          >
            <RotateCcw /> retry
          </Button>
        )}
        {b.links.length > 0 && (
          <span className="mt-1 flex flex-wrap gap-1.5">
            {b.links.map((l, j) => (
              <Button
                key={j}
                variant="outline"
                size="xs"
                onClick={() => openLink(l, onOpenNote)}
              >
                <ArrowUpRight /> {l.label}
              </Button>
            ))}
          </span>
        )}
      </div>
    </div>
  )
}

function ConversationView({ bubbles, sessionId, onOpenNote, onOpenInChat, onRetry, onReply, composerOpen }: {
  bubbles: TodoChatBubble[]
  sessionId: string | null
  onOpenNote: (path: string) => void
  onOpenInChat: (sessionId: string) => void
  /** Omitted on stream threads — error bubbles render without a retry. */
  onRetry?: () => void
  onReply: () => void
  composerOpen: boolean
}) {
  const shown = bubbles.slice(-MAX_BUBBLES)
  const hidden = bubbles.length - shown.length
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {hidden > 0 && sessionId && (
        <Button
          variant="ghost"
          size="xs"
          pill
          onClick={() => onOpenInChat(sessionId)}
          className="self-center"
        >
          {hidden} earlier message{hidden === 1 ? '' : 's'} — open in chat
        </Button>
      )}
      {shown.map((b, i) => (
        <Bubble key={i} b={b} onOpenNote={onOpenNote} onRetry={onRetry} />
      ))}
      {!composerOpen && (
        <Button
          variant="outline"
          size="xs"
          pill
          onClick={onReply}
          className="w-fit"
        >
          <Plus /> reply
        </Button>
      )}
    </div>
  )
}

function ItemRow({ item, isRunning, needsApproval = null, commentOpen, sessionId, bubbles, depth = 0, changed = false, dimmed = false, spotlight = false, collapsed = false, isCursor = false, editRequest, onPoint, onToggleCollapsed, childRows, onAddSub, onToggle, onCommitText, onDismiss, onRun, onStop, onOpenNote, onOpenSource, onToggleComment, onComment, onOpenInChat, onEnterNext }: {
  item: TodoItem
  /** Opens the item's source chip (sprint T6). */
  onOpenSource?: (source: TodoLink) => void
  isRunning: boolean
  /** The live run is suspended on a permission prompt — approve from the chat. */
  needsApproval?: string | null
  commentOpen: boolean
  sessionId: string | null
  bubbles: TodoChatBubble[]
  /** 0 = top-level, 1 = sub-item. One level only. */
  depth?: number
  /** Activity since the user last looked — renders the unread dot. */
  changed?: boolean
  /** Triage filter active and this row doesn't match. */
  dimmed?: boolean
  /** The composer is replying to this row — lift it gently. */
  spotlight?: boolean
  /** Collapsed = just the line + a one-line preview; content hidden. */
  collapsed?: boolean
  /** The keyboard cursor is on this row (j/k, 2026-12-22 sprint T3). */
  isCursor?: boolean
  /** Bumped by E on the cursor row: open the inline editor. */
  editRequest?: number
  /** A click on the row moves the cursor here, so the keys act on it next. */
  onPoint?: () => void
  onToggleCollapsed?: () => void
  /** Rendered sub-item rows (built by the parent view) + sub composer. */
  childRows?: React.ReactNode
  /** Top-level only: open the "add sub-task" input. */
  onAddSub?: () => void
  onToggle: (checked: boolean) => void
  onCommitText: (text: string) => void
  onDismiss: () => void
  onRun: () => void
  /** Stop the live run — the mistaken-assign escape hatch. */
  onStop?: () => void
  onOpenNote: (path: string) => void
  onToggleComment: () => void
  onComment: (message: string) => void
  onOpenInChat: (sessionId: string) => void
  /** Sub-items only: Enter while editing continues the indented list —
   * commit this line, open the next step's composer (bullet-list muscle
   * memory). */
  onEnterNext?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(item.text + todoTokenSuffix(item))
  const mention = useMention(draft, setDraft)
  const rowRef = useRef<HTMLDivElement>(null)
  // E opens the editor once per press: the request it last answered is kept,
  // so the cursor coming back to this row does not reopen it. Answered while
  // rendering, React's way to follow a prop without an effect.
  const [answeredEdit, setAnsweredEdit] = useState(editRequest)
  if (editRequest !== undefined && editRequest !== answeredEdit) {
    setAnsweredEdit(editRequest)
    if (!item.checked) {
      setDraft(item.text + todoTokenSuffix(item))
      setEditing(true)
    }
  }
  useEffect(() => {
    if (isCursor) rowRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [isCursor])
  // The live exchange renders as bubbles; a checked item collapses back to
  // its compact receipt lines so the list stays a list.
  const showConversation = !item.checked && bubbles.length > 0
  const doneChildren = item.children.filter((c) => c.checked).length
  const allChildrenDone = item.children.length > 0 && doneChildren === item.children.length

  const commit = () => {
    setEditing(false)
    const text = draft.trim().replace(/\s+/g, ' ')
    if (text === (item.text + todoTokenSuffix(item)).trim()) return
    onCommitText(text)
  }

  const lastReceipt = item.receipts[item.receipts.length - 1]
  const showGoChip = item.delegated && !item.checked && !isRunning && item.receipts.length === 0
  // Anything under the line makes the row collapsible.
  const collapsible = bubbles.length > 0 || item.children.length > 0 || item.receipts.length > 0
  const isCollapsed = collapsed && collapsible
  const collapsedPreview = isCollapsed && bubbles.length > 0 ? previewLine(bubbles) : null

  return (
    <div
      ref={rowRef}
      data-reveal-host=""
      data-todo-key={item.key}
      data-cursor={isCursor ? '' : undefined}
      aria-current={isCursor ? 'true' : undefined}
      // Steps render inside their parent's row: only the nearest row takes the cursor.
      onMouseDown={(e) => { if ((e.target as HTMLElement).closest('[data-todo-key]') === e.currentTarget) onPoint?.() }}
      className={`relative flex items-start gap-2.5 rounded-md px-2 py-[5px] transition-colors duration-100 hover:bg-accent ${dimmed ? 'opacity-35' : ''} ${
        spotlight ? 'bg-card ring-1 ring-primary/25' : isCursor ? 'bg-accent ring-1 ring-ring/40' : ''
      }`}
    >
      {changed && (
        <span
          title="Changed since you last looked"
          className="absolute -left-1 top-[15px] size-1.5 rounded-full bg-primary"
        />
      )}
      {!item.checked && item.receipts.some((r) => r.kind === 'question') && (
        /* Needs-you tick: short, beside the title only — never tall enough
           to read as a structural rail. */
        <span title="Rowboat needs an answer from you" className="absolute -left-3 top-[9px] h-4 w-[2.5px] rounded-xs bg-warning/80" />
      )}
      {collapsible && onToggleCollapsed && (
        <IconTip label={isCollapsed ? 'Expand' : 'Collapse'}>
          <Reveal asChild shown={isCollapsed}>
            <IconButton
              label={isCollapsed ? 'Expand' : 'Collapse'}
              size="xs"
              onClick={onToggleCollapsed}
              className="absolute -left-5 top-[7px]"
            >
              <ChevronDown className={`size-3.5 transition-transform ${isCollapsed ? '-rotate-90' : ''} motion-reduce:transition-none`} />
            </IconButton>
          </Reveal>
        </IconTip>
      )}
      <Checkbox
        checked={item.checked}
        onChange={(e) => onToggle(e.target.checked)}
        className="mt-[3px]"
      />
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="relative">
            {mention.show && <MentionPopup onPick={mention.complete} />}
            <Input
              variant="inline"
              size="xs"
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Tab' && mention.show) { e.preventDefault(); mention.complete(); return }
                if (e.key === 'Enter') {
                  commit()
                  if (draft.trim() && onEnterNext) onEnterNext()
                }
                if (e.key === 'Escape') { setDraft(item.text + todoTokenSuffix(item)); setEditing(false) }
              }}
              className="-mx-1.5 text-base"
            />
          </div>
        ) : (
          <div
            onClick={() => { if (!item.checked) { setDraft(item.text + todoTokenSuffix(item)); setEditing(true) } }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if ((e.key === 'Enter' || e.key === ' ') && !item.checked) {
                e.preventDefault()
                setDraft(item.text + todoTokenSuffix(item))
                setEditing(true)
              }
            }}
            role={item.checked ? undefined : 'button'}
            tabIndex={item.checked ? undefined : 0}
            aria-label={item.checked ? undefined : `Edit to-do: ${item.text}`}
            className={`cursor-text rounded-xs text-base focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${item.checked ? 'text-muted-foreground line-through' : changed ? 'font-semibold' : ''}`}
          >
            <TextWithMentions text={item.text} onOpenLink={(l) => openLink(l, onOpenNote)} />
            <ItemMetaChips item={item} />
            {item.proposed && (
              <Badge pill className="ml-2 align-middle">via rowboat</Badge>
            )}
            {item.source && (
              <SourceChip source={item.source} onOpen={onOpenSource ?? ((l) => openLink(l, onOpenNote))} />
            )}
            {item.children.length > 0 && (
              <span
                className={`${CHIP} ml-2 ${allChildrenDone && !item.checked ? 'bg-selected font-semibold text-primary' : 'text-muted-foreground'}`}
                title={allChildrenDone && !item.checked ? 'All steps done — check it off?' : undefined}
              >
                {doneChildren}/{item.children.length}
              </span>
            )}
            {isRunning && needsApproval && (
              /* Suspended on a permission prompt — the prompt itself renders
                 in the chat surface, so the chip is a door, not a form. */
              <Button
                variant="secondary"
                size="xs"
                onClick={(e) => { e.stopPropagation(); if (sessionId) onOpenInChat(sessionId) }}
                className="ml-2"
                tooltip={needsApproval}
              >
                <Bot /> approve in chat
              </Button>
            )}
            {isRunning && !needsApproval && (
              <span className={`${CHIP} ml-2 animate-pulse bg-selected text-primary`}>
                <Spinner size="xs" /> working…
              </span>
            )}
            {isRunning && onStop && (
              /* Always visible while running — a mistaken assign must be
                 stoppable without hunting through a hover tray. */
              <IconTip label="Stop this run">
                <Button
                  variant="destructive-ghost"
                  size="xs"
                  onClick={(e) => { e.stopPropagation(); onStop() }}
                  aria-label="Stop this run"
                  className="ml-1"
                >
                  <Square className="size-2.5 fill-current" /> stop
                </Button>
              </IconTip>
            )}
            {showGoChip && !lastReceipt && (
              <Button variant="secondary" size="xs" onClick={(e) => { e.stopPropagation(); onRun() }} className="ml-2">
                <Bot /> run
              </Button>
            )}
            {/* One-click delegation — prepends the mention, which routes
                through the same "typed @rowboat" go path. */}
            {!item.delegated && !item.checked && !isRunning && (
              <Reveal asChild>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={(e) => { e.stopPropagation(); onCommitText(`@rowboat ${item.text}`) }}
                  className="ml-2"
                >
                  <Bot /> assign
                </Button>
              </Reveal>
            )}
          </div>
        )}
        {isCollapsed ? (
          // The stream's trick: one muted line says where this ended up;
          // clicking it (or the chevron) expands.
          collapsedPreview && (
            <TextButton
              variant={bubbles[bubbles.length - 1]?.kind === 'error' ? 'destructive' : 'muted'}
              onClick={onToggleCollapsed}
              className="block w-full truncate text-left text-sm"
            >
              <span className="text-ink-faint">↳ </span>
              {bubbles.length} repl{bubbles.length === 1 ? 'y' : 'ies'} · {collapsedPreview}
            </TextButton>
          )
        ) : (
          <>
            {showConversation ? (
              <ConversationView
                bubbles={bubbles}
                sessionId={sessionId}
                onOpenNote={onOpenNote}
                onOpenInChat={onOpenInChat}
                onRetry={onRun}
                onReply={onToggleComment}
                composerOpen={commentOpen}
              />
            ) : (
              <ReceiptRow item={item} onOpenNote={onOpenNote} onRetry={onRun} onOpenThread={onToggleComment} />
            )}
            {commentOpen && (
              <CommentComposer onSend={onComment} onCancel={onToggleComment} />
            )}
            {childRows}
          </>
        )}
      </div>
      {/* One floating action tray on hover or keyboard focus — team-chat
          grammar: zero resting clutter, one surface to learn. Kept inside
          the row's own band so it never reads as the previous row's
          controls. Opacity (not display) so Tab can reach the buttons. */}
      <Reveal asChild>
        <Card variant="toolbar" size="none" className="absolute right-1 top-1 z-10 flex items-center gap-0.5 p-0.5">
          {!showConversation && (
            <IconTip label="Reply — tell @rowboat something about this">
              <IconButton
                label="Reply to this item"
                size="sm"
                onClick={onToggleComment}
              >
                <Plus />
              </IconButton>
            </IconTip>
          )}
          {onAddSub && depth === 0 && (
            <IconTip label="Add a sub-task">
              <IconButton
                label="Add a sub-task"
                size="sm"
                onClick={onAddSub}
              >
                <ListPlus />
              </IconButton>
            </IconTip>
          )}
          {sessionId && (
            <IconTip label="Open the full conversation in the sidebar">
              <IconButton
                label="Open the full conversation in the sidebar"
                size="sm"
                onClick={() => onOpenInChat(sessionId)}
              >
                <ArrowUpRight />
              </IconButton>
            </IconTip>
          )}
          <IconTip label="Dismiss — moves to Done & dismissed, restorable">
            <IconButton
              label="Dismiss"
              size="sm"
              onClick={onDismiss}
            >
              <X />
            </IconButton>
          </IconTip>
        </Card>
      </Reveal>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Composer — with the @rowboat autocomplete popup
// ---------------------------------------------------------------------------

// The page-bottom composer is PURELY the assistant — no modes, nothing to
// remember. Tasks are born where tasks live (the add-row inside the list),
// or by meaning: an @rowboat mention here creates a delegated item, and
// "add X to my list" works because the copilot has the todo-add tool.
function Composer({ onSubmit }: { onSubmit: (text: string, kind: 'task' | 'chat') => void }) {
  const [text, setText] = useState('')
  const mention = useMention(text, setText)
  const isTask = mentionsRowboat(text)

  const submit = () => {
    const t = text.trim()
    if (!t) return
    setText('')
    onSubmit(t, isTask ? 'task' : 'chat')
  }

  return (
    <div className="relative">
      {mention.show && <MentionPopup onPick={mention.complete} />}
      {/* Exception (kit/card): the ask bar's composer frame around a bare input and its button. */}
      <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
        <Input
          variant="bare"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Tab' && mention.show) { e.preventDefault(); mention.complete(); return }
            if (e.key === 'Enter') { e.preventDefault(); submit() }
          }}
          placeholder="Ask anything… mention @rowboat to hand off a task"
          className="min-w-0 flex-1 text-base"
        />
        <Button
          variant="outline"
          size="sm"
          onClick={submit}
          disabled={!text.trim()}
        >
          {isTask ? 'Add task' : 'Ask'}
        </Button>
      </div>
    </div>
  )
}

// The to-do door, where to-dos live: a slim always-there row at the end of
// the list. Enter appends the line — no model, no modes. The header's
// "New to-do" button and the N shortcut land here via focusSignal.
function AddItemRow({ onAdd, onHandoff, focusSignal }: {
  onAdd: (text: string) => void
  onHandoff?: (text: string) => void
  focusSignal?: number
}) {
  const [text, setText] = useState('')
  const mention = useMention(text, setText)
  const inputRef = useRef<HTMLInputElement>(null)
  // "call Sam fri !1" saves as "call Sam due:… !1" (2026-12-22, sprint T4);
  // the chips show what was read before Enter.
  const parsed = useMemo(() => parseQuickAdd(text), [text])
  useEffect(() => {
    if (!focusSignal) return
    inputRef.current?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'center',
    })
    inputRef.current?.focus()
  }, [focusSignal])
  // Delegation is a message to the agent — the moment the mention lands,
  // composition moves to the full composer where model/attachments apply.
  useEffect(() => {
    if (onHandoff && mentionsRowboat(text)) {
      onHandoff(text)
      setText('')
    }
  }, [text, onHandoff])
  return (
    <div className="group/add relative mt-0.5 flex items-center gap-2.5 rounded-md px-2 py-[5px] transition-colors duration-100 hover:bg-accent focus-within:bg-accent">
      {mention.show && <MentionPopup onPick={mention.complete} />}
      <Plus className="size-4 shrink-0 text-ink-faint" />
      <Input
        variant="bare"
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Tab' && mention.show) { e.preventDefault(); mention.complete(); return }
          if (e.key === 'Enter' && text.trim()) {
            e.preventDefault()
            onAdd(parsed.line)
            setText('')
          }
          if (e.key === 'Escape') e.currentTarget.blur()
        }}
        placeholder="Add a to-do… “fri !1” sets a day, @rowboat hands it off"
        aria-label="Add a to-do"
        className="min-w-0 flex-1 text-base"
      />
      <QuickAddPreview parsed={parsed} />
      {!text && (
        <Keys keys={['N']} className="group-focus-within/add:hidden" />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

type ArchivedEntry = {
  month: string
  blockIndex: number
  date: string | null
  item: TodoItem
}

/** Collapse bubble markup for one-line previews: filepath fences become
 * their filenames, other fences a [code] marker, inline markers drop. */
function stripBubbleMarkup(text: string): string {
  return text
    .replace(/```filepath[ \t]*\n?([\s\S]*?)```/g, (_all, body: string) =>
      body.split('\n').map((s) => s.trim()).filter(Boolean).map((p) => p.split('/').pop()).join(', '))
    .replace(/```[\w-]*[ \t]*\n?[\s\S]*?```/g, '[code]')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function previewLine(bubbles: TodoChatBubble[]): string {
  const last = bubbles[bubbles.length - 1]
  if (!last) return ''
  if (last.role === 'user') return `You: ${stripBubbleMarkup(last.text)}`
  if (last.kind === 'error') return `failed: ${last.text}`
  const links = last.links.map((l) => l.label).join(', ')
  return stripBubbleMarkup(last.text) || links
}

// Everything dismissed or cleared lands here (todo/archive/), listed below
// the composer and restorable — nothing typed into the list is ever lost.
function ArchivedSection({ entries, onRestore, onDelete, onOpenNote }: {
  entries: ArchivedEntry[]
  onRestore: (entry: ArchivedEntry) => void
  onDelete: (entry: ArchivedEntry) => void
  onOpenNote: (path: string) => void
}) {
  const [open, setOpen] = useState(false)
  // Deleting a dismissed to-do can't be undone, so it asks first (2026-12-10).
  const [deleting, setDeleting] = useState<ArchivedEntry | null>(null)
  if (entries.length === 0) return null
  return (
    <div className="border-t border-border/60 px-1 py-2.5">
      <RowButton
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground"
      >
        <span className={`transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
        Done &amp; dismissed · {entries.length}
      </RowButton>
      {open && (
        <div className="mt-2 flex flex-col">
          {entries.map((entry) => (
            <div data-reveal-host="" key={`${entry.month}:${entry.blockIndex}`} className="flex items-start gap-2.5 rounded-lg px-2 py-1.5">
              <span className="mt-[3px] size-4 shrink-0 text-center text-sm leading-4 text-ink-faint">
                {entry.item.checked ? '✓' : '·'}
              </span>
              <div className="min-w-0 flex-1">
                <div className={`text-base text-muted-foreground ${entry.item.checked ? 'line-through' : ''}`}>
                  <TextWithMentions text={entry.item.text} onOpenLink={(l) => openLink(l, onOpenNote)} />
                  {entry.date && <span className="ml-2 text-xs text-muted-foreground">{entry.date}</span>}
                </div>
                {entry.item.receipts.length > 0 && (
                  <div className="mt-0.5 flex flex-wrap gap-1.5">
                    {entry.item.receipts.flatMap((r) => r.links).map((l, j) => (
                      <Button
                        key={j}
                        variant="outline"
                        size="xs"
                        onClick={() => openLink(l, onOpenNote)}
                      >
                        <ArrowUpRight /> {l.label}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
              <IconTip label="Bring this back onto the list">
                <Reveal asChild>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onRestore(entry)}
                    aria-label="Restore"
                    className="mt-0.5"
                  >
                    <RotateCcw /> restore
                  </Button>
                </Reveal>
              </IconTip>
              <IconTip label="Delete forever">
                <Reveal asChild>
                  <Button
                    variant="destructive-ghost"
                    size="xs"
                    onClick={() => setDeleting(entry)}
                    aria-label="Delete forever"
                    className="mt-0.5"
                  >
                    <Trash2 /> delete
                  </Button>
                </Reveal>
              </IconTip>
            </div>
          ))}
        </div>
      )}
      <ConfirmDialog open={deleting !== null}
          onOpenChange={(o) => { if (!o) setDeleting(null) }}
          onConfirm={() => { if (deleting) onDelete(deleting); setDeleting(null) }}
          title="Delete this to-do forever?"
          description={<>&ldquo;{deleting?.item.text}&rdquo; is removed from the archive and can&rsquo;t be brought back.</>}
          confirmLabel="Delete forever"
          destructive />
    </div>
  )
}

export function TodoView({ onOpenNote, onOpenInChat, onFocusComposer, composer, onComposeTodo, composeTarget, getRunModel, onOpenCodeSession, attendedSessionId, onOpenAppSearch, onOpenSource }: TodoViewProps) {
  const [blocks, setBlocks] = useState<TodoBlock[] | null>(null)
  const [running, setRunning] = useState<Set<string>>(new Set())
  // Live runs suspended on a permission prompt (manual mode): key → message.
  // Ephemeral overlay — cleared when the run settles or the user heads to
  // the chat to approve.
  const [needsApproval, setNeedsApproval] = useState<Record<string, string>>({})
  const [sessions, setSessions] = useState<Record<string, string>>({})
  const [conversations, setConversations] = useState<Record<string, TodoChatBubble[]>>({})
  const [archived, setArchived] = useState<ArchivedEntry[]>([])
  const [showCallout, setShowCallout] = useState(false)
  // The suggestion tray + the planner's Home controls.
  const [suggestions, setSuggestions] = useState<string[]>([])
  // The tray's DOM node — the header's count pill scrolls here.
  const suggestionsRef = useRef<HTMLDivElement>(null)
  const [planner, setPlanner] = useState<{ slug: string | null; active: boolean; frequency: 'morning' | 'twice' | 'thrice' } | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  const [plannerMenuOpen, setPlannerMenuOpen] = useState(false)
  const plannerMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!plannerMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!plannerMenuRef.current?.contains(e.target as Node)) setPlannerMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlannerMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [plannerMenuOpen])
  const [commentKey, setCommentKey] = useState<string | null>(null)
  const [subDraftFor, setSubDraftFor] = useState<string | null>(null)
  // Bumped by the header's "New to-do" button and the N shortcut; the
  // add-row scrolls into view and takes focus.
  const [addFocusSignal, setAddFocusSignal] = useState(0)
  const focusAddRow = useCallback(() => setAddFocusSignal((n) => n + 1), [])
  // Attention: triage filter + changed-since-last-look baseline.
  const [sessionUpdatedAt, setSessionUpdatedAt] = useState<Record<string, string>>({})
  const [seenBaseline, setSeenBaseline] = useState<string>(() => localStorage.getItem('todo.seenBaseline') ?? new Date(0).toISOString())
  // Per-session read marks: opening a thread (expand, or into the sidebar)
  // clears its dot immediately — the global baseline only advances on blur.
  const [sessionSeenAt, setSessionSeenAt] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('todo.sessionSeenAt') ?? '{}') as Record<string, string> } catch { return {} }
  })
  const markSessionSeen = useCallback((sessionId: string) => {
    // Dual-write while the seen-state migrates: the workspace registry is
    // what the Deck (and later Skipper/notifications) read; localStorage
    // still drives the row dots until phase 4 retires it.
    void window.ipc.invoke('home:markSeen', { sessionId }).catch(() => { /* Best effort: it may show as new once more */ })
    setSessionSeenAt((m) => {
      const next = { ...m, [sessionId]: new Date().toISOString() }
      // Bounded: drop the oldest marks past 300 — old sessions age out of
      // the dot logic via the blur baseline anyway.
      const keys = Object.keys(next)
      if (keys.length > 300) {
        for (const k of keys.sort((a, b) => next[a].localeCompare(next[b])).slice(0, keys.length - 300)) delete next[k]
      }
      localStorage.setItem('todo.sessionSeenAt', JSON.stringify(next))
      return next
    })
  }, [])
  // Per-row collapse (chevron) — a reading preference, persisted locally.
  const [collapsedRows, setCollapsedRows] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('todo.collapsedRows') ?? '{}') as Record<string, boolean> } catch { return {} }
  })
  const setRowCollapsed = useCallback((key: string, value: boolean) => {
    setCollapsedRows((m) => {
      const next = { ...m, [key]: value }
      localStorage.setItem('todo.collapsedRows', JSON.stringify(next))
      return next
    })
  }, [])

  const blocksRef = useRef<TodoBlock[] | null>(null)
  // Edits go to core one item at a time, in order (2026-12-21, sprint T2:
  // they replaced a debounced save of the whole list). The screen changes
  // at once; each op follows on the queue.
  const opQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingOpsRef = useRef(0)
  const refetchWantedRef = useRef(false)

  // `#` dismisses after a beat (2026-12-22, sprint T3): the dismissal is held
  // for the undo window, as email holds an archive (lib/email-undo), because
  // a dismissed item cannot be put back with its id. Until it is sent the
  // item is off the screen but still on disk, so a reload hides it too.
  const heldKeysRef = useRef<Set<string>>(new Set())
  const dismissKeyRef = useRef<(key: string) => Promise<void>>(async () => {})
  const [heldDismissals] = useState(() => createPendingThreadActions<{ threadId: string }>(async (action) => {
    try {
      await dismissKeyRef.current(action.threadId)
    } finally {
      heldKeysRef.current.delete(action.threadId)
    }
  }))

  const adopt = (list: TodoList) => {
    let shown = list.blocks
    for (const key of heldKeysRef.current) shown = withoutItem(shown, key)
    blocksRef.current = shown
    setBlocks(shown)
  }

  const refetch = useCallback(async () => {
    // Local edits win: while an edit is on its way to disk, the list on
    // disk is older than the screen. Catch up once the queue drains.
    if (pendingOpsRef.current > 0) {
      refetchWantedRef.current = true
      return
    }
    const res = await window.ipc.invoke('todo:get', null)
    adopt(res.list)
    setRunning(new Set(res.running))
    setSessions(res.sessions)
    setSuggestions(res.suggestions)
    void window.ipc.invoke('todo:listArchived', null).then((r) => setArchived(r.items)).catch(() => {})
    // Session freshness feeds the items' changed-since-you-looked dots.
    void window.ipc.invoke('sessions:list', {}).then(({ sessions: all }) => {
      setSessionUpdatedAt(Object.fromEntries(all.map((s) => [s.sessionId, s.updatedAt])))
    }).catch(() => {})
    // Conversations are derived per session; fetch them all (lists are small).
    const keys = Object.keys(res.sessions)
    const fetched = await Promise.all(
      keys.map(async (key) => {
        try {
          const conv = await window.ipc.invoke('todo:getConversation', { key })
          return [key, conv.bubbles] as const
        } catch {
          return [key, []] as const
        }
      }),
    )
    setConversations(Object.fromEntries(fetched))
  }, [])

  const refetchRef = useRef(refetch)
  useEffect(() => { refetchRef.current = refetch }, [refetch])

  /** Show `next` now and send `op` after the ops before it. A failed op
   * says so and reloads the list from disk. */
  const enqueueOp = useCallback((next: TodoBlock[] | null, op: () => Promise<{ success: boolean; error?: string }>): Promise<void> => {
    if (next) {
      blocksRef.current = next
      setBlocks(next)
    }
    pendingOpsRef.current += 1
    const run = opQueueRef.current.then(async () => {
      try {
        const res = await op()
        if (!res.success) throw new Error(res.error ?? 'Unknown error')
      } catch (err) {
        sayFailed('Could not save your to-do', err)
        refetchWantedRef.current = true
      } finally {
        pendingOpsRef.current -= 1
        if (pendingOpsRef.current === 0 && refetchWantedRef.current) {
          refetchWantedRef.current = false
          void refetchRef.current()
        }
      }
    })
    opQueueRef.current = run
    return run
  }, [])

  /** Resolves once every edit sent so far has reached disk. */
  const settleOps = useCallback(() => opQueueRef.current, [])

  useEffect(() => {
    void refetch()
  }, [refetch])
  // ⌘⇧T added one from elsewhere while Home is showing (core does not echo its own writes).
  useEffect(() => {
    const onAdded = () => { void refetch() }
    window.addEventListener(TODO_ADDED_EVENT, onAdded)
    return () => window.removeEventListener(TODO_ADDED_EVENT, onAdded)
  }, [refetch])

  useEffect(() => {
    void window.ipc.invoke('todo:getPlanner', null).then(setPlanner).catch(() => {})
  }, [])

  const runPlannerNow = useCallback(async () => {
    if (!planner?.slug || suggesting) return
    setSuggesting(true)
    const before = suggestions.length
    try {
      const res = await window.ipc.invoke('bg-task:run', {
        slug: planner.slug,
        context: 'On-demand refresh from the Home surface — focus on what changed since your last run (new mail, meeting notes, calendar). Same bar as always: few and good, zero is fine.',
      })
      await refetch()
      if (!res.success) {
        toast.error('Suggestion run failed', { description: res.error ?? 'Check Background agents for details.' })
      }
    } finally {
      setSuggesting(false)
      // A beat for the refetch above; compare via fresh fetch result.
      void window.ipc.invoke('todo:get', null).then((r) => {
        if (r.suggestions.length <= before) toast('Nothing new worth suggesting', { description: 'Rowboat looked and came back empty-handed — that\'s a feature.' })
      }).catch(() => {})
    }
  }, [planner, suggesting, suggestions.length, refetch])

  const acceptSuggestion = useCallback(async (text: string) => {
    await window.ipc.invoke('todo:acceptSuggestion', { text })
    await refetch()
  }, [refetch])

  const declineSuggestion = useCallback(async (text: string) => {
    await window.ipc.invoke('todo:declineSuggestion', { text })
    await refetch()
    toast('Suggestion declined', {
      action: {
        label: "Don't suggest things like this",
        onClick: () => {
          void window.ipc.invoke('todo:teach', { text }).then(() => {
            toast.success('Noted — rule added to todo/preferences.md')
          })
        },
      },
    })
  }, [refetch])

  useEffect(() => {
    const off = window.ipc.on('todo:events', (event: TodoEventType) => {
      if (event.type === 'run_start') {
        setRunning((s) => new Set(s).add(event.key))
        return
      }
      if (event.type === 'attention') {
        setNeedsApproval((a) => ({ ...a, [event.key]: event.message }))
        void refetch()
        return
      }
      if (event.type === 'run_complete' || event.type === 'run_error') {
        setRunning((s) => {
          const next = new Set(s)
          next.delete(event.key)
          return next
        })
        setNeedsApproval((a) => {
          if (!(event.key in a)) return a
          const next = { ...a }
          delete next[event.key]
          return next
        })
        if (!event.key.startsWith('chat:') && event.type === 'run_complete' && !localStorage.getItem(CALLOUT_KEY)) {
          setShowCallout(true)
        }
      }
      void refetch()
    })
    return off
  }, [refetch])

  // "Seen" baseline: leaving the window marks everything current as seen —
  // what changes while you're away gets the dot and the catch-up strip.
  useEffect(() => {
    const markSeen = () => {
      const now = new Date().toISOString()
      localStorage.setItem('todo.seenBaseline', now)
      setSeenBaseline(now)
    }
    window.addEventListener('blur', markSeen)
    return () => window.removeEventListener('blur', markSeen)
  }, [])

  // Dock chats advance without todo:events — follow the session index feed
  // (debounced: it fires per turn event) so the items' dots stay current.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.ipc.on('sessions:events', () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void refetch(), 600)
    })
    return () => {
      off()
      if (timer) clearTimeout(timer)
    }
  }, [refetch])

  // ---- Threads: the main-process registry, read but no longer drawn.
  // It routes code sessions to the Code section and feeds the J queue.
  const [deckThreads, setDeckThreads] = useState<HomeThread[]>([])
  const deckThreadsRef = useRef(deckThreads)
  deckThreadsRef.current = deckThreads
  // A J jump flashes the thread's source row with the spotlight treatment.
  const [flashKey, setFlashKey] = useState<string | null>(null)
  const deckCycleRef = useRef(0)
  useEffect(() => {
    let cancelled = false
    const fetchThreads = async () => {
      try {
        const res = await window.ipc.invoke('home:threads', {})
        if (!cancelled) setDeckThreads(res.threads)
      } catch {
        // Registry unavailable — the queue simply stays empty.
      }
    }
    void fetchThreads()
    const off = window.ipc.on('home:threadsChanged', () => { void fetchThreads() })
    return () => { cancelled = true; off() }
  }, [])

  const runItem = useCallback((key: string) => {
    setRunning((s) => new Set(s).add(key))
    void window.ipc.invoke('todo:runItem', { key, model: getRunModel?.() })
  }, [getRunModel])

  const commentOnItem = useCallback((key: string, message: string) => {
    setCommentKey(null)
    setRunning((s) => new Set(s).add(key))
    // Optimistic bubble; the canonical one arrives with the next refetch.
    setConversations((c) => ({ ...c, [key]: [...(c[key] ?? []), { role: 'user', text: message, links: [] }] }))
    void window.ipc.invoke('todo:comment', { key, message, model: getRunModel?.() })
  }, [getRunModel])

  // Every door into a session marks it read — expand, or off to the sidebar.
  const openInChat = useCallback((sessionId: string) => {
    markSessionSeen(sessionId)
    // Code threads open in the Code section instead of the dock: the
    // workbench (diffs, terminal, run timeline) carries the SAME
    // conversation in its right pane — a code session IS a chat session —
    // so the dock alone would just hide the diff half of the work. Every
    // Home door (item trays, receipts, approve chips, stream rows) funnels
    // through here and inherits the routing.
    if (onOpenCodeSession && deckThreadsRef.current.some((t) => t.sessionId === sessionId && t.kind === 'code')) {
      onOpenCodeSession(sessionId)
      return
    }
    onOpenInChat(sessionId)
  }, [markSessionSeen, onOpenInChat, onOpenCodeSession])

  // J's landing: spotlight the thread's source item in place; threads with
  // no list row (chats, code sessions) open in the dock instead.
  const jumpToThread = useCallback((thread: HomeThread) => {
    if (thread.todoKey) {
      const el = document.querySelector(`[data-todo-key="${CSS.escape(thread.todoKey)}"]`)
      if (el) {
        el.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'center',
        })
        const key = thread.todoKey
        setFlashKey(key)
        window.setTimeout(() => setFlashKey((k) => (k === key ? null : k)), 1800)
        return
      }
    }
    openInChat(thread.sessionId)
  }, [openInChat])
  const jumpToThreadRef = useRef(jumpToThread)
  useEffect(() => { jumpToThreadRef.current = jumpToThread }, [jumpToThread])

  // The fallback composer's chat door — the thread lives in the dock now.
  const startChat = useCallback(async (text: string) => {
    const res = await window.ipc.invoke('todo:startChat', { text })
    if (res.success && res.sessionId) openInChat(res.sessionId)
  }, [openInChat])

  const addItem = useCallback(async (text: string) => {
    // Flush edits first so the appended line lands on the saved file.
    await settleOps()
    await window.ipc.invoke('todo:addItem', { text, run: mentionsRowboat(text) })
    await refetch()
  }, [refetch, settleOps])

  const clearCompleted = useCallback(async () => {
    await settleOps()
    await window.ipc.invoke('todo:clearCompleted', null)
    await refetch()
  }, [refetch, settleOps])

  const dismissKey = useCallback(async (key: string) => {
    // Flush edits so the archived copy matches the screen.
    await settleOps()
    const itemText = (() => {
      for (const b of blocksRef.current ?? []) {
        if (b.kind !== 'item') continue
        if (b.item.key === key) return b.item.text
        const child = b.item.children.find((c) => c.key === key)
        if (child) return child.text
      }
      return null
    })()
    const res = await window.ipc.invoke('todo:dismiss', { key })
    await refetch()
    if (res.success && res.wasProposed && itemText) {
      // The dismissal already taught by example; this offers the durable rule.
      toast('Suggestion dismissed', {
        description: 'Rowboat won\'t re-suggest this one.',
        action: {
          label: "Don't suggest things like this",
          onClick: () => {
            void window.ipc.invoke('todo:teach', { text: itemText }).then(() => {
              toast.success('Noted — rule added to todo/preferences.md')
            })
          },
        },
      })
    }
  }, [refetch, settleOps])

  useEffect(() => { dismissKeyRef.current = dismissKey }, [dismissKey])
  // Leaving Home, or the page going away, sends what is still held.
  useEffect(() => () => { void heldDismissals.flushAll() }, [heldDismissals])
  useEffect(() => {
    const onPageHide = () => { if (heldDismissals.busy > 0) void heldDismissals.flushAll() }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [heldDismissals])

  const addSub = useCallback(async (parentKey: string, text: string) => {
    // The composer stays open — Enter lands this step with the cursor
    // already on the next one (bullet-list muscle memory); Escape ends it.
    await settleOps()
    await window.ipc.invoke('todo:addSubItem', { parentKey, text, run: mentionsRowboat(text) })
    await refetch()
  }, [refetch, settleOps])

  // The screen after a change to one sub-item (null = remove the row).
  const withChild = useCallback((index: number, ci: number, updater: (c: TodoItem) => TodoItem | null): TodoBlock[] | null => {
    const next = [...blocksRef.current!]
    const blk = next[index]
    if (blk.kind !== 'item') return null
    const children = [...blk.item.children]
    const updated = updater(children[ci])
    if (updated === null) children.splice(ci, 1)
    else children[ci] = updated
    next[index] = { kind: 'item', item: { ...blk.item, children } }
    return next
  }, [])

  /** Rename an item; the text's trailing tokens set its fields. Typing
   * @rowboat into a line is the go signal, once the text is on disk. */
  const commitText = useCallback((next: TodoBlock[] | null, item: TodoItem, text: string) => {
    const startsRun = !item.delegated && mentionsRowboat(text) && !item.checked
    const sent = enqueueOp(next, () => window.ipc.invoke('todo:update', { key: item.key, text }))
    if (startsRun) void sent.then(() => runItem(item.key))
  }, [enqueueOp, runItem])

  const itemBlocks = (blocks ?? []).map((b, i) => ({ block: b, index: i }))
  const hasCompleted = itemBlocks.some(({ block }) => block.kind === 'item' && block.item.checked)

  // ---- The J queue: threads waiting on an answer, oldest first, so J
  // always serves the longest wait. Snoozed threads are parked out of it
  // (they return on time or on activity); the attended thread — the live
  // call's own conversation — never joins, the queue is for unattended work.
  const deckNeedsYou = deckThreads
    .filter((t) => t.sessionId !== attendedSessionId)
    .filter((t) => (t.status === 'needs-you' || t.status === 'ready') && !t.snoozed && !t.dismissed)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  const deckNeedsYouRef = useRef(deckNeedsYou)
  deckNeedsYouRef.current = deckNeedsYou

  // ---- Keyboard triage (2026-12-22, sprint T3) --------------------------
  // A row cursor (j/k or ↑/↓) the triage keys act on: x completes, e edits,
  // # dismisses, ⌥↑/⌥↓ reorder, z undoes. Keys are inert while typing.
  // Shift+J is the waiting-thread queue that plain J was before. The keys
  // are listed in lib/todo-shortcuts ("?") and lib/todo-commands (⌘K).
  const [cursorKey, setCursorKey] = useState<string | null>(null)
  const [editRequest, setEditRequest] = useState<{ key: string; n: number } | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [paletteCommands, setPaletteCommands] = useState<TodoCommand[] | null>(null)
  const [paletteReturnFocus, setPaletteReturnFocus] = useState<HTMLElement | null>(null)
  const isFolded = (it: TodoItem) => it.children.length > 0 && (collapsedRows[it.key] ?? (conversations[it.key]?.length ?? 0) > 0)
  // ---- The tabs (2026-12-22, sprint T5, lib/todo-views): All is the file;
  // Today, Upcoming, Someday and Done are the same items sorted by date.
  // The last tab is remembered; the cursor and the moves see only what the
  // tab shows, and moves only where the tab is in file order.
  const [view, setViewState] = useState<TodoViewId>(() => {
    try {
      const saved = localStorage.getItem('todo.view')
      return TODO_VIEWS.some((v) => v.id === saved) ? (saved as TodoViewId) : 'all'
    } catch { return 'all' }
  })
  const setView = useCallback((next: TodoViewId) => {
    setViewState(next)
    try { localStorage.setItem('todo.view', next) } catch { /* private window: not remembered */ }
  }, [])
  const viewRef = useRef(view)
  viewRef.current = view
  const shownRows = viewRows(blocks ?? [], view)
  const counts = viewCounts(blocks ?? [])
  const shownBlocks = shownRows.flatMap((r) => (r.kind === 'block' ? [r.block] : []))
  const moveScopeRef = useRef<TodoBlock[]>([])
  moveScopeRef.current = viewKeepsFileOrder(view) ? shownBlocks : []
  const rows = cursorRows(shownBlocks, isFolded)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  // A cursor whose row has gone (edited away on disk, removed) rests on nothing.
  const cursorOn = cursorKey !== null && rows.includes(cursorKey) ? cursorKey : null

  // What z can undo, newest last. Completing and moving are sent at once and
  // undone by the opposite op; a dismiss is held (above) and undone by
  // cancelling it. Each entry lives as long as the undo window.
  const undoStackRef = useRef<{ key: string; at: number; undo: () => void }[]>([])
  const liveUndo = () => {
    const now = Date.now()
    undoStackRef.current = undoStackRef.current.filter((entry) => now - entry.at < UNDO_WINDOW_MS)
    return undoStackRef.current
  }
  const pushUndo = (key: string, undo: () => void) => {
    liveUndo().push({ key, at: Date.now(), undo })
  }
  const undoLast = (): boolean => {
    const entry = liveUndo().pop()
    if (!entry) return false
    toast.dismiss(TODO_UNDO_TOAST_ID)
    entry.undo()
    setCursorKey(entry.key)
    return true
  }
  const undoToast = (message: string) => {
    toast(message, { id: TODO_UNDO_TOAST_ID, duration: UNDO_WINDOW_MS, action: { label: 'Undo', onClick: () => { undoLast() } } })
  }

  const sendToggle = (key: string, checked: boolean) => window.ipc.invoke('todo:toggle', { key, checked })
  const toggleAt = (key: string) => {
    const now = blocksRef.current
    const found = now && findItem(now, key)
    if (!now || !found) return
    const was = found.item.checked
    const steps = found.parent ? [] : found.item.children.map((c) => [c.key, c.checked] as const)
    void enqueueOp(withChecked(now, key, !was), () => sendToggle(key, !was))
    pushUndo(key, () => {
      void enqueueOp(withChecked(blocksRef.current ?? [], key, was), () => sendToggle(key, was))
      // A parent's toggle set every step; put back the ones that differed.
      for (const [stepKey, stepChecked] of steps) {
        if (stepChecked === was) continue
        void enqueueOp(withChecked(blocksRef.current ?? [], stepKey, stepChecked), () => sendToggle(stepKey, stepChecked))
      }
    })
    if (!was) undoToast('Completed')
  }

  const sendMove = (op: MoveOp) => window.ipc.invoke('todo:move', { key: op.key, targetKey: op.targetKey, position: op.position })
  const moveAt = (key: string, dir: -1 | 1) => {
    const now = blocksRef.current
    const op = now && moveOneStep(moveScopeRef.current, key, dir)
    if (!now || !op) return
    const back = placementOf(now, key)
    void enqueueOp(applyMove(now, op), () => sendMove(op))
    // No toast: ⌥↓ is pressed in runs, and z is there.
    if (back) pushUndo(key, () => { void enqueueOp(applyMove(blocksRef.current ?? [], back), () => sendMove(back)) })
  }

  const dismissAt = (key: string) => {
    const now = blocksRef.current
    const found = now && findItem(now, key)
    if (!now || !found || heldKeysRef.current.has(key)) return
    setCursorKey(cursorAfterRemoval(rowsRef.current, key, found.item.children.map((c) => c.key)))
    heldKeysRef.current.add(key)
    const next = withoutItem(now, key)
    blocksRef.current = next
    setBlocks(next)
    heldDismissals.add({ threadId: key })
    pushUndo(key, () => {
      if (!heldDismissals.cancel(key)) return
      heldKeysRef.current.delete(key)
      void refetch()
    })
    undoToast('Dismissed')
  }

  // `h` snoozes the row (2026-12-22, sprint T6) with email's picker. The
  // snooze is one field sent at once (todo:update), so z undoes it by
  // sending the old one back, as it does a complete. Steps go where their
  // parent does, so only a top-level, open to-do takes a snooze.
  const [snoozeKey, setSnoozeKey] = useState<string | null>(null)
  const snoozable = (key: string | null) => {
    const found = key && blocksRef.current ? findItem(blocksRef.current, key) : null
    return found && !found.parent && !found.item.checked ? found.item : null
  }
  const sendSnooze = (key: string, until: string | null) => window.ipc.invoke('todo:update', { key, snoozeUntil: until })
  const snoozeAt = (key: string, until: string | null) => {
    const now = blocksRef.current
    const item = snoozable(key)
    if (!now || !item) return
    const was = item.snoozeUntil ?? null
    if (was === until) return
    const next = withSnooze(now, key, until)
    // Off the tab on screen (Today → Upcoming): the cursor moves on, as after a dismiss.
    const after = next.find((b) => b.kind === 'item' && b.item.key === key)
    if (viewRef.current !== 'all' && after?.kind === 'item' && viewOf(after.item) !== viewRef.current) {
      setCursorKey(cursorAfterRemoval(rowsRef.current, key, item.children.map((c) => c.key)))
    }
    void enqueueOp(next, () => sendSnooze(key, until))
    pushUndo(key, () => { void enqueueOp(withSnooze(blocksRef.current ?? [], key, was), () => sendSnooze(key, was)) })
    undoToast(until ? `Snoozed until ${whenLabel(until)}` : 'Unsnoozed')
  }
  const openSnooze = (key: string) => {
    if (snoozable(key)) setSnoozeKey(key)
  }

  // A snooze comes back to Today at its time with nobody touching the list:
  // re-render then (sprint T6). Long waits re-check hourly, so a sleeping
  // laptop's clock jump is caught too.
  const [, setResurfaceTick] = useState(0)
  const resurfaceAt = nextResurface(blocks ?? [])?.getTime() ?? null
  useEffect(() => {
    if (resurfaceAt === null) return
    const wait = Math.min(Math.max(resurfaceAt - Date.now(), 0) + 50, 60 * 60 * 1000)
    const timer = setTimeout(() => setResurfaceTick((n) => n + 1), wait)
    return () => clearTimeout(timer)
  }, [resurfaceAt])

  const triageRef = useRef({ cursorOn, toggleAt, moveAt, dismissAt, undoLast, openSnooze })
  triageRef.current = { cursorOn, toggleAt, moveAt, dismissAt, undoLast, openSnooze }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey) return
      if (isEditableTarget(e.target)) return
      // A dialog or menu (the archive's confirm, the planner menu) keeps its keys.
      if ((e.target as Element | null)?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      const t = triageRef.current
      const key = t.cursorOn
      if (e.altKey) {
        if (key && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault()
          t.moveAt(key, e.key === 'ArrowUp' ? -1 : 1)
        }
        return
      }
      switch (e.key) {
        case 'j':
        case 'ArrowDown':
          e.preventDefault()
          setCursorKey((k) => stepCursor(rowsRef.current, k, 1))
          return
        case 'k':
        case 'ArrowUp':
          e.preventDefault()
          setCursorKey((k) => stepCursor(rowsRef.current, k, -1))
          return
        case 'J': {
          // The idle-worker key: cycle the threads waiting on you, oldest
          // first — each press jumps to the next one's row on the list.
          const waiting = deckNeedsYouRef.current
          if (waiting.length === 0) return
          e.preventDefault()
          jumpToThreadRef.current(waiting[deckCycleRef.current % waiting.length])
          deckCycleRef.current += 1
          return
        }
        case 'x':
          if (!key) return
          e.preventDefault()
          t.toggleAt(key)
          return
        case 'e':
          if (!key) return
          e.preventDefault()
          setEditRequest((r) => ({ key, n: (r?.n ?? 0) + 1 }))
          return
        case '#':
        case 'Delete':
          if (!key) return
          e.preventDefault()
          t.dismissAt(key)
          return
        case 'h':
          if (!key) return
          e.preventDefault()
          t.openSnooze(key)
          return
        case 'z':
          if (t.undoLast()) e.preventDefault()
          return
        case 'n':
          e.preventDefault()
          focusAddRow()
          return
        case 'c':
          if (!onFocusComposer) return
          e.preventDefault()
          onFocusComposer()
          return
        case '?':
          e.preventDefault()
          setHelpOpen(true)
          return
        case 'Escape':
          if (key) setCursorKey(null)
          return
        case '1': case '2': case '3': case '4': case '5':
          e.preventDefault()
          setView(TODO_VIEWS[Number(e.key) - 1].id)
          return
        case 'Tab':
          // Only with nothing focused: Tab from a control still moves focus.
          if (e.target !== document.body) return
          e.preventDefault()
          setView(cycleView(viewRef.current, e.shiftKey ? -1 : 1))
          return
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [focusAddRow, onFocusComposer, setView])

  // ⌘K on Home lists the to-do commands, as it does in email: claimed in the
  // capture phase, before App's binding, and the app's search is one of the
  // commands. Hidden sections run no effects, so this listens only on Home.
  const paletteContextRef = useRef<() => TodoCommand[]>(() => [])
  paletteContextRef.current = () => {
    const target = cursorOn && blocksRef.current ? findItem(blocksRef.current, cursorOn) : null
    return todoCommands({
      hasTarget: Boolean(target),
      targetChecked: Boolean(target?.item.checked),
      canMoveUp: Boolean(cursorOn && moveOneStep(moveScopeRef.current, cursorOn, -1)),
      canMoveDown: Boolean(cursorOn && moveOneStep(moveScopeRef.current, cursorOn, 1)),
      canSnooze: Boolean(snoozable(cursorOn)),
      targetSnoozed: Boolean(snoozable(cursorOn)?.snoozeUntil && isSnoozed(snoozable(cursorOn)!)),
      view: viewRef.current,
      canUndo: liveUndo().length > 0,
      waiting: deckNeedsYouRef.current.length,
      hasComposer: Boolean(onFocusComposer),
      hasAppSearch: Boolean(onOpenAppSearch),
    }, isMac)
  }
  const paletteOpenRef = useRef(false)
  paletteOpenRef.current = paletteCommands !== null
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e, 'search') || helpOpen) return
      e.preventDefault()
      e.stopPropagation()
      if (paletteOpenRef.current) {
        setPaletteCommands(null)
        return
      }
      setPaletteReturnFocus(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null)
      setPaletteCommands(paletteContextRef.current())
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [helpOpen])

  const runCommand = useCallback((command: TodoCommand) => {
    setPaletteCommands(null)
    // After the dialog has closed and handed focus back.
    window.setTimeout(() => {
      if (command.appSearch) {
        onOpenAppSearch?.()
        return
      }
      for (const event of keyEvents(command.keys, isMac)) document.body.dispatchEvent(event)
    }, 0)
  }, [onOpenAppSearch])
  const shortcutSheet = useMemo(() => todoShortcuts(isMac), [])

  const isChanged = (key: string): boolean => {
    const sid = sessions[key]
    if (!sid) return false
    const updatedAt = sessionUpdatedAt[sid] ?? ''
    return updatedAt > seenBaseline && updatedAt > (sessionSeenAt[sid] ?? '')
  }

  // ---- Spotlight: connect the composer's destination to its source row ----
  const spotKey = composeTarget?.kind === 'comment' ? composeTarget.key
    : composeTarget?.kind === 'sub' ? composeTarget.parentKey
    : null
  const spotSession = composeTarget?.kind === 'chatReply' ? composeTarget.sessionId : null
  const blockContainsSpot = (i: TodoItem) => i.key === spotKey || i.children.some((c) => c.key === spotKey)
  const lastBubbleText = (bubbles: TodoChatBubble[] | undefined): string | undefined => {
    const last = bubbles?.[bubbles.length - 1]
    if (!last) return undefined
    return last.kind === 'error' ? `failed: ${last.text}` : last.text
  }
  return (
    // The narrow page (2026-12-10, "pages look the same"), its list scrolling over
    // the composer, both in the page's column.
    <Page title="Todos" width="narrow" body="bleed" actions={<>
              {suggestions.length > 0 && (
                <IconTip label="Suggestions waiting for your accept — jump to them">
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => suggestionsRef.current?.scrollIntoView({
                      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                      block: 'center',
                    })}
                  >
                    <Sparkles /> {suggestions.length} suggested
                  </Button>
                </IconTip>
              )}
              {planner?.slug && (
                <div ref={plannerMenuRef} className="relative flex items-center">
                  <IconTip label="Ask Rowboat for suggestions now">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void runPlannerNow()}
                      disabled={suggesting}
                    >
                      {suggesting ? <Spinner size="sm" /> : <Sparkles />}
                      Suggest
                    </Button>
                  </IconTip>
                  <IconButton
                    label="Suggestion settings"
                    size="sm"
                    onClick={() => setPlannerMenuOpen((v) => !v)}
                  >
                    <ChevronDown />
                  </IconButton>
                  {plannerMenuOpen && (
                    <Card variant="floating" size="sm" className="absolute right-0 top-full z-20 mt-1 w-64">
                      <div className="text-base font-medium">Suggest automatically</div>
                      {/* Off is the default — the schedule spends tokens only
                          after an explicit opt-in. ✦ Suggest always works. */}
                      <div className="mt-2 flex flex-col gap-1.5 text-base">
                        <label className="flex cursor-pointer items-center gap-2">
                          <Radio
                            name="planner-frequency"
                            checked={!planner.active}
                            onChange={() => {
                              void window.ipc.invoke('todo:setPlanner', { active: false }).then(setPlanner)
                            }}
                          />
                          Don't run on its own
                        </label>
                        {([['morning', 'Every morning (6:30–9:30)'], ['twice', 'Morning & midday'], ['thrice', 'Morning, midday & evening']] as const).map(([value, label]) => (
                          <label key={value} className="flex cursor-pointer items-center gap-2">
                            <Radio
                              name="planner-frequency"
                              checked={planner.active && planner.frequency === value}
                              onChange={() => {
                                void window.ipc.invoke('todo:setPlanner', { active: true, frequency: value }).then(setPlanner)
                              }}
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                      <div className="mt-2.5 text-xs text-muted-foreground">
                        Off by default. The ✦ Suggest button always works; suggestions wait for your accept either way.
                      </div>
                    </Card>
                  )}
                </div>
              )}
              {hasCompleted && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void clearCompleted()}
                >
                  Clear done
                </Button>
              )}
          </>}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* min-h-full lets the archive's mt-auto push it to the bottom edge
            on a short list; once the list outgrows the pane it just flows. */}
        <PageColumn width="narrow" className="flex min-h-full flex-col gap-5 pb-8">
          {/* The list */}
          <div className={`transition-opacity duration-200 ${spotSession ? 'opacity-60' : ''}`}>
            <div className="flex items-center justify-between gap-2 px-1 pb-2">
              <Segmented
                label="To-do views — 1 to 5, or Tab"
                size="sm"
                value={view}
                onChange={setView}
                options={TODO_VIEWS.map((v) => ({ value: v.id, label: v.label, count: v.id === 'done' || counts[v.id] === 0 ? undefined : counts[v.id] }))}
              />
              <IconTip label="New to-do — press N">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={focusAddRow}
                  aria-keyshortcuts="n"
                >
                  <Plus /> New to-do
                </Button>
              </IconTip>
            </div>
            {blocks === null ? (
              <LoadingState size="sm" />
            ) : (
              shownRows.map((row) => {
                if (row.kind === 'group') {
                  return (
                    <div
                      key={`group:${row.id}`}
                      className={`px-2 pb-0.5 pt-2.5 text-sm font-medium ${row.tone === 'overdue' ? 'text-destructive' : 'text-muted-foreground'}`}
                    >
                      {row.label}
                    </div>
                  )
                }
                const { block, index } = row
                if (block.kind === 'raw') {
                  if (block.text.trim() === '') return <div key={index} className="h-2" />
                  return (
                    <div key={index} className="px-2 py-1 text-base font-medium text-muted-foreground">
                      {block.text.replace(/^#+\s*/, '')}
                    </div>
                  )
                }
                const item = block.item
                return (
                  <ItemRow
                    key={`${index}:${item.key}`}
                    item={item}
                    depth={0}
                    changed={isChanged(item.key)}
                    dimmed={spotKey !== null && !blockContainsSpot(item)}
                    spotlight={item.key === spotKey || item.key === flashKey}
                    isCursor={cursorOn === item.key}
                    editRequest={editRequest?.key === item.key ? editRequest.n : undefined}
                    onPoint={() => setCursorKey(item.key)}
                    collapsed={collapsedRows[item.key] ?? (conversations[item.key]?.length ?? 0) > 0}
                    onToggleCollapsed={() => {
                      const wasCollapsed = collapsedRows[item.key] ?? (conversations[item.key]?.length ?? 0) > 0
                      // Expanding is reading — clear the row's dot.
                      if (wasCollapsed && sessions[item.key]) markSessionSeen(sessions[item.key])
                      setRowCollapsed(item.key, !wasCollapsed)
                    }}
                    isRunning={running.has(item.key)}
                    needsApproval={needsApproval[item.key] ?? null}
                    onToggle={(checked) => {
                      const next = [...blocksRef.current!]
                      // The parent carries its steps, both ways: checking it
                      // completes them, unchecking reopens them (core does
                      // the same in toggleItem).
                      next[index] = {
                        kind: 'item',
                        item: { ...item, checked, children: item.children.map((c) => (c.checked === checked ? c : { ...c, checked })) },
                      }
                      void enqueueOp(next, () => window.ipc.invoke('todo:toggle', { key: item.key, checked }))
                    }}
                    onCommitText={(text) => {
                      const next = [...blocksRef.current!]
                      if (text === '') {
                        next.splice(index, 1)
                        void enqueueOp(next, () => window.ipc.invoke('todo:remove', { key: item.key }))
                        return
                      }
                      // The key is the item's id: an edit keeps its thread
                      // (2026-12-21, sprint T1). The draft carries the
                      // tokens, so core sets the fields back from the text.
                      next[index] = { kind: 'item', item: { ...withoutTokens(item), text, delegated: mentionsRowboat(text) } }
                      commitText(next, item, text)
                    }}
                    onDismiss={() => void dismissKey(item.key)}
                    onRun={() => runItem(item.key)}
                    onStop={() => void window.ipc.invoke('todo:stopRun', { key: item.key })}
                    onOpenNote={onOpenNote}
                    onOpenSource={onOpenSource}
                    commentOpen={commentKey === item.key}
                    sessionId={sessions[item.key] ?? null}
                    bubbles={conversations[item.key] ?? []}
                    onToggleComment={() => {
                      setRowCollapsed(item.key, false)
                      if (onComposeTodo) onComposeTodo({ kind: 'comment', key: item.key, itemText: item.text, quote: lastBubbleText(conversations[item.key]) })
                      else setCommentKey(commentKey === item.key ? null : item.key)
                    }}
                    onComment={(message) => commentOnItem(item.key, message)}
                    onOpenInChat={openInChat}
                    onAddSub={() => {
                      setRowCollapsed(item.key, false)
                      setSubDraftFor(subDraftFor === item.key ? null : item.key)
                    }}
                    childRows={(item.children.length > 0 || subDraftFor === item.key) && (
                      <div className="ml-1 mt-1 flex flex-col border-l-2 border-border pl-3">
                        {item.children.map((child, ci) => (
                          <ItemRow
                            key={`${index}:${ci}:${child.key}`}
                            item={child}
                            depth={1}
                            changed={isChanged(child.key)}
                            spotlight={child.key === spotKey || child.key === flashKey}
                            isCursor={cursorOn === child.key}
                            editRequest={editRequest?.key === child.key ? editRequest.n : undefined}
                            onPoint={() => setCursorKey(child.key)}
                            collapsed={collapsedRows[child.key] ?? (conversations[child.key]?.length ?? 0) > 0}
                            onToggleCollapsed={() => {
                              const wasCollapsed = collapsedRows[child.key] ?? (conversations[child.key]?.length ?? 0) > 0
                              if (wasCollapsed && sessions[child.key]) markSessionSeen(sessions[child.key])
                              setRowCollapsed(child.key, !wasCollapsed)
                            }}
                            isRunning={running.has(child.key)}
                            needsApproval={needsApproval[child.key] ?? null}
                            onToggle={(checked) => void enqueueOp(
                              withChild(index, ci, (c) => ({ ...c, checked })),
                              () => window.ipc.invoke('todo:toggle', { key: child.key, checked }),
                            )}
                            onCommitText={(text) => {
                              if (text === '') {
                                void enqueueOp(withChild(index, ci, () => null), () => window.ipc.invoke('todo:remove', { key: child.key }))
                                return
                              }
                              commitText(withChild(index, ci, (c) => ({ ...withoutTokens(c), text, delegated: mentionsRowboat(text) })), child, text)
                            }}
                            onDismiss={() => void dismissKey(child.key)}
                            onRun={() => runItem(child.key)}
                            onStop={() => void window.ipc.invoke('todo:stopRun', { key: child.key })}
                            onOpenNote={onOpenNote}
                            onOpenSource={onOpenSource}
                            onEnterNext={() => setSubDraftFor(item.key)}
                            commentOpen={commentKey === child.key}
                            sessionId={sessions[child.key] ?? null}
                            bubbles={conversations[child.key] ?? []}
                            onToggleComment={() => (onComposeTodo
                              ? onComposeTodo({ kind: 'comment', key: child.key, itemText: child.text, quote: lastBubbleText(conversations[child.key]) })
                              : setCommentKey(commentKey === child.key ? null : child.key))}
                            onComment={(message) => commentOnItem(child.key, message)}
                            onOpenInChat={openInChat}
                          />
                        ))}
                        {subDraftFor === item.key && (
                          <SubComposer
                            onSubmit={(text) => void addSub(item.key, text)}
                            onCancel={() => setSubDraftFor(null)}
                            onHandoff={onComposeTodo ? (text) => {
                              setSubDraftFor(null)
                              onComposeTodo({ kind: 'sub', parentKey: item.key, parentText: item.text, prefill: text })
                            } : undefined}
                          />
                        )}
                      </div>
                    )}
                  />
                )
              })
            )}
            {blocks !== null && !itemBlocks.some(({ block }) => block.kind === 'item') && (
              <div className="px-2 py-2 text-sm text-muted-foreground">
                <TextWithMentions text="Nothing on the list — add your first to-do below, or mention @rowboat to hand one off." />
              </div>
            )}
            {blocks !== null && view !== 'all' && itemBlocks.some(({ block }) => block.kind === 'item') && shownBlocks.length === 0 && (
              <div className="px-2 py-2 text-sm text-muted-foreground">{EMPTY_VIEW[view]}</div>
            )}
            {blocks !== null && view !== 'done' && (
              // Plain to-dos are typed in place — no chat chrome. Typing
              // @rowboat hands the text off to the composer below, where
              // model and attachments apply to the delegated run.
              <AddItemRow
                // On Today a to-do typed with no day is due today, or it
                // would vanish to Someday as it lands.
                onAdd={(text) => void addItem(view === 'today' ? withDueToday(text) : text)}
                onHandoff={onComposeTodo ? (text) => onComposeTodo({ kind: 'todo', prefill: text }) : undefined}
                focusSignal={addFocusSignal}
              />
            )}
          </div>

          {/* First-completion callout — shown once, ever */}
          {showCallout && (
            <div className="flex items-center gap-2 rounded-lg bg-muted px-4 py-2.5 text-base">
              <Bot className="size-4 shrink-0 text-primary" />
              <span className="flex-1">@rowboat finished an item — the → line under it links to what it did. Hit ＋ on the row to refine the work with a comment; 💬 opens the whole conversation in the sidebar.</span>
              <IconButton
                label="Dismiss"
                size="sm"
                onClick={() => { localStorage.setItem(CALLOUT_KEY, '1'); setShowCallout(false) }}
              >
                <X />
              </IconButton>
            </div>
          )}

          {/* The suggestion tray — proposals awaiting your accept. Never
              part of the list until you say so. The warning tint is this
              surface's "needs your decision" color — the one tinted block
              on the page. */}
          {suggestions.length > 0 && (
            <div ref={suggestionsRef} className="flex flex-col gap-1 rounded-lg bg-warning/[0.06] px-2.5 py-2">
              <div className="px-1 text-sm font-medium text-warning/80">Suggested</div>
              <div>
                {suggestions.map((text) => {
                  // A suggestion's source rides in its line (sprint T6); show it as the chip.
                  const said = splitTodoSource(text)
                  return (
                  <div key={text} className="group/sugg flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-100 hover:bg-warning/[0.07]">
                    <Sparkles className="size-3.5 shrink-0 text-warning/70" />
                    <span className="min-w-0 flex-1 text-base">
                      <TextWithMentions text={said.text} onOpenLink={(l) => openLink(l, onOpenNote)} />
                      {said.source && <SourceChip source={said.source} onOpen={onOpenSource ?? ((l) => openLink(l, onOpenNote))} />}
                    </span>
                    <IconTip label="Add to your list">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void acceptSuggestion(text)}
                        aria-label="Accept suggestion"
                      >
                        <Check /> Add
                      </Button>
                    </IconTip>
                    <IconTip label="Decline — Rowboat learns from this">
                      <IconButton
                        label="Decline suggestion"
                        size="sm"
                        onClick={() => void declineSuggestion(text)}
                      >
                        <X />
                      </IconButton>
                    </IconTip>
                  </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* The page's floor: Done & dismissed — the archive, restorable —
              and the file note. mt-auto keeps them on the bottom edge
              instead of trailing right under a short list. */}
          <div className="mt-auto flex flex-col gap-5">
            {(view === 'all' || view === 'done') && <ArchivedSection
              entries={archived}
              onOpenNote={onOpenNote}
              onRestore={(entry) => {
                void (async () => {
                  await settleOps()
                  await window.ipc.invoke('todo:restore', { month: entry.month, blockIndex: entry.blockIndex, key: entry.item.key })
                  await refetch()
                })()
              }}
              onDelete={(entry) => {
                void (async () => {
                  const result = await window.ipc.invoke('todo:deleteArchived', { month: entry.month, blockIndex: entry.blockIndex, key: entry.item.key })
                  if (!result.success) toast.error(result.error ?? 'Could not delete the to-do')
                  await refetch()
                })()
              }}
            />}

            <div className="text-xs text-muted-foreground">
              Saved to <code className="rounded-xs bg-muted px-1">~/.rowboat/todo.md</code> — done items archive to <code className="rounded-xs bg-muted px-1">todo/archive/</code>.
            </div>
          </div>
        </PageColumn>
      </div>

      {/* The assistant composer — hidden until something summons it:
          typing @rowboat in the list hands off here, and reply/comment
          affordances land here with their destination chip. Dismissing
          the chip (Escape/✕) or sending puts it away again. */}
      {composeTarget != null && (
        <div className="shrink-0 border-t border-foreground/[0.06] bg-background pb-5 pt-3">
          <PageColumn width="narrow">
            {composer ?? <Composer onSubmit={(text, kind) => void (kind === 'task' ? addItem(text) : startChat(text))} />}
          </PageColumn>
        </div>
      )}
      <KeyCommandPalette
        commands={paletteCommands}
        groups={TODO_COMMAND_GROUPS}
        title="To-do commands"
        returnFocus={paletteReturnFocus}
        onOpenChange={(open) => { if (!open) setPaletteCommands(null) }}
        onRun={runCommand}
      />
      {(() => {
        // The `h` picker (sprint T6): email's, on the to-do under the cursor.
        const target = snoozeKey ? snoozable(snoozeKey) : null
        const snoozedNow = target?.snoozeUntil && isSnoozed(target) ? target.snoozeUntil : null
        return (
          <SnoozePicker
            open={target !== null}
            onOpenChange={(open) => { if (!open) setSnoozeKey(null) }}
            title={snoozedNow ? `Snoozed until ${whenLabel(snoozedNow)}` : 'Snooze until…'}
            onPick={(until) => {
              setSnoozeKey(null)
              if (target) snoozeAt(target.key, snoozeValue(until))
            }}
            onUnsnooze={snoozedNow ? () => {
              setSnoozeKey(null)
              if (target) snoozeAt(target.key, null)
            } : undefined}
          />
        )
      })()}
      <ShortcutSheetDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        shortcuts={shortcutSheet}
        categories={TODO_SHORTCUT_CATEGORIES}
        placeholder="Filter by action or key (complete, x, ⌥↑)…"
      />
    </Page>
  )
}
