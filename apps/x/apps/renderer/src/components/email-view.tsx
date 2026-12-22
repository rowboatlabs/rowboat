import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Archive, Bell, BellOff, BellRing, Bold, BookUser, Check, CheckCheck, Clock, FileText, Forward, Italic, Link as LinkIcon, List, ListOrdered, Mail, MailX, Paperclip, Quote, Redo2, RefreshCw, Reply, ReplyAll, Send, SlidersHorizontal, Sparkles, SquarePen, Star, StarOff, Strikethrough, Trash2, Undo2, X } from 'lucide-react'
import { useEditor, EditorContent, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Placeholder from '@tiptap/extension-placeholder'
import type { blocks } from '@x/shared'
import { cn } from '@/lib/utils'
import { toast } from '@/components/kit/toast'
import { threadUnsubscribeTarget } from '@x/shared/src/email-unsubscribe.js'
import { formatSnoozeTime } from '@/lib/email-snooze'
import { scheduleOptions } from '@/lib/email-schedule'
import { choiceFromPick, reminderChipLabel, reminderOptions, reminderTime, type ReminderChoice, type ReminderTrigger } from '@/lib/email-reminders'
import { emailCommands, keyEvents, type EmailCommand, type EmailSplitAction } from '@/lib/email-commands'
import { EmailCommandPalette } from '@/components/email-command-palette'
import { EmailShortcutsDialog } from '@/components/email-shortcuts-dialog'
import { EmailBatchBar } from '@/components/email-batch-bar'
import { instantSearch, mergeSearchResults } from '@/lib/email-instant-search'
import { expandSnippet, firstNameOf, semicolonOpensSnippets, snippetHtml } from '@/lib/email-snippets'
import { SnippetPalette } from '@/components/email-snippet-palette'
import { ReminderTriggerToggle, SnoozePicker } from '@/components/email-snooze-picker'
import { createPendingThreadActions, neighbourAfterRemoval, UNDO_WINDOW_MS, type PendingThreadAction, type ThreadActionKind } from '@/lib/email-undo'
import { MAX_WARM_THREADS, prefetchTargets, pruneLru, touchLru } from '@/lib/email-prefetch'
import { batchTurnsOn, conversations, extendPick, neighbourAfterBatch, pickedInOrder, pickRange, prunePicked, togglePicked } from '@/lib/email-selection'
import * as analytics from '@/lib/analytics'
import { initialExpanded, quoteTarget, readingActionFor, stepMessage } from '@/lib/email-reading'
import { attachmentActionFor, composerTotalLabel, formatAttachmentSize, MAX_ATTACHMENT_BYTES, previewStart, rowAttachmentLabel, threadAttachments } from '@/lib/email-attachments'
import { AttachmentPreviewDialog, MessageAttachments } from '@/components/email-attachments'
import { openAttachmentExternally, saveAllAttachments } from '@/lib/email-attachment-actions'
import { contactFiles, contactHistory, extractName, threadContacts, type ContactFile } from '@/lib/email-contact'
import { ContactDrawer } from '@/components/email-contact-drawer'
import { prepareEmailHtml, splitPlainTextQuote, stripQuotedReplyText, QUOTED_CLASS } from '@/lib/email-quotes'
import { BUILTIN_LABELS, labelNameFor, orderedCategoryIds, type EmailLabelInfo } from '@/lib/email-labels'
import { replyReadyThreads } from '@/lib/email-reply-ready'
import { CYCLED_VIEW_NAMES, cycleInboxView, inboxTabs, inboxViewRows, liveUnreadCount, splitIdOf, splitView, vipCandidate, type InboxFilter, type InboxTab } from '@/lib/email-views'
import { activeSplits, moveSenderToSplit, splitNameFor, threadSplitId, type EmailSplit } from '@x/shared/src/email-splits.js'
import { MoveToSplitPicker, SplitTabBar, SplitsDialog, type SplitDraft } from '@/components/email-splits'
import { useConfirm } from '@/components/kit/use-confirm'
import { domainOf, isSharedDomain, threadVipEntry, vipEntryFor } from '@x/shared/src/email-vip.js'
import { EmailRail, type EmailRailSelection } from '@/components/email-rail'
import { OutboxContext, OutboxList, OutboxMessageCard, useOnline, useOutbox, type OutboxActions } from '@/components/email-outbox'
import { outboxForThread, sentSince, type OutboxItemInfo } from '@/lib/email-outbox'
import { EmailThreadContextMenu } from '@/components/email-thread-context-menu'
import { useTheme } from '@/contexts/theme-context'
import { SettingsDialog } from '@/components/settings-dialog'
import { Button, IconButton, Pressable, RowButton, TextButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Card } from '@/components/kit/card'
import { Textarea } from '@/components/kit/textarea'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { SearchField } from '@/components/kit/search-field'
import { EmptyState, Spinner } from '@/components/kit/page'
import { failed, sayFailed } from '@/lib/say-failed'
import { isMac, isShortcut } from '@/lib/shortcuts'
import { Keys } from '@/components/keys'

type GmailThread = blocks.GmailThread
type GmailThreadMessage = blocks.GmailThreadMessage
type GmailConnectionStatus = {
  connected: boolean
  hasRequiredScope: boolean
  missingScopes: string[]
  email: string | null
}

function formatInboxTime(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMin = Math.round(diffMs / 60000)
  if (diffMin < 1) return 'now'
  if (diffMin < 60) return `${diffMin}m`
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) return `${Math.round(diffMin / 60)}h`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return 'Yest'
  if (diffMs < 7 * 24 * 60 * 60 * 1000) return date.toLocaleDateString([], { weekday: 'short' })
  if (date.getFullYear() === now.getFullYear()) return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: '2-digit' })
}

function formatFullDate(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function extractAddress(from?: string): string {
  if (!from) return ''
  return from.match(/<([^>]+)>/)?.[1] ?? from
}

function snippet(text?: string): string {
  return (text || '').replace(/\s+/g, ' ').trim().slice(0, 180)
}

function getInitial(from?: string): string {
  return (extractName(from)[0] || '?').toUpperCase()
}

// One of the theme's eight identity hues per sender, by hash (2026-12-07,
// consistent-ui theme); the notes email block picks the same way.
function avatarColor(from?: string): string {
  const value = from || 'unknown'
  let hash = 0
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) >>> 0
  return `var(--identity-${(hash % 8) + 1})`
}

function latestMessage(thread: GmailThread): GmailThreadMessage | undefined {
  return thread.messages[thread.messages.length - 1]
}

// Date dividers inside the Important subsections. All buckets are calendar
// buckets: "This week" runs from the most recent Sunday, not a rolling 7
// days — on a Thursday, last Friday files under Earlier. Yesterday wins over
// the week bucket when they straddle the Sunday boundary.
type DateBucket = 'today' | 'yesterday' | 'week' | 'earlier'

const DATE_BUCKET_LABELS: Record<DateBucket, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'This week',
  earlier: 'Earlier',
}

function dateBucketOf(value?: string): DateBucket {
  if (!value) return 'earlier'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'earlier'
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return 'today'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return 'yesterday'
  const weekStart = new Date(now)
  weekStart.setDate(now.getDate() - now.getDay())
  weekStart.setHours(0, 0, 0, 0)
  if (date.getTime() >= weekStart.getTime()) return 'week'
  return 'earlier'
}

function withDateDividers(threads: GmailThread[], renderThread: (thread: GmailThread) => ReactNode): ReactNode[] {
  const out: ReactNode[] = []
  let prev: DateBucket | null = null
  threads.forEach((thread, index) => {
    // A thread back from snooze or a reminder sits where it came back, so it is dated by that.
    const bucket = dateBucketOf(thread.reminderDueAt || thread.snoozeWokeAt || latestMessage(thread)?.date || thread.date)
    if (bucket !== prev) {
      prev = bucket
      // Keyed by position too: threads arrive newest-first, but a stray
      // out-of-order thread would repeat a bucket.
      out.push(
        <div key={`bucket-${bucket}-${index}`} className="gmail-date-divider">
          {DATE_BUCKET_LABELS[bucket]}
        </div>,
      )
    }
    out.push(renderThread(thread))
  })
  return out
}

// The label set (chips, filter pills, rail rows, correction dropdown) lives in
// lib/email-labels — shared with the filter rail.
type EmailCategory = string

// The user sent the latest message and someone else is in the conversation —
// the ball is in their court. Derived from the messages on every render (never
// stored) so it can't go stale the way an arrival-time label would.
function isAwaitingThem(thread: GmailThread, selfEmail: string | null | undefined): boolean {
  const self = (selfEmail || '').trim().toLowerCase()
  if (!self) return false
  const latest = latestMessage(thread)
  if (!(latest?.from || '').toLowerCase().includes(self)) return false
  return thread.messages.some((m) => m.from && !m.from.toLowerCase().includes(self))
}

function daysSince(value?: string): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  return Math.max(0, Math.floor((Date.now() - ms) / 86_400_000))
}

function waitingChip(thread: GmailThread): string {
  const days = daysSince(latestMessage(thread)?.date || thread.date)
  return days && days > 0 ? `Waiting ${days}d` : 'Waiting'
}

// Split a raw header recipient string (e.g. `"Jo Bloggs" <jo@x.com>, b@y.com`) into
// individual address tokens, respecting commas inside quotes/angle brackets.
function splitAddresses(raw?: string): string[] {
  if (!raw) return []
  const tokens: string[] = []
  let buf = ''
  let inQuote = false
  let depth = 0
  for (const ch of raw) {
    if (ch === '"') inQuote = !inQuote
    else if (ch === '<') depth += 1
    else if (ch === '>') depth = Math.max(0, depth - 1)
    if ((ch === ',' || ch === ';' || ch === '\n') && !inQuote && depth === 0) {
      const token = buf.trim()
      if (token) tokens.push(token)
      buf = ''
      continue
    }
    buf += ch
  }
  const last = buf.trim()
  if (last) tokens.push(last)
  return tokens
}

// Display label for a recipient chip: the display name if present, else the bare address.
function recipientLabel(token: string): string {
  const named = token.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/)
  if (named?.[1]?.trim()) return named[1].trim()
  return extractAddress(token)
}

// Dedupe tokens by lowercased email address, dropping any whose address is in `exclude`.
function dedupeRecipients(tokens: string[], exclude: Set<string>): string[] {
  const seen = new Set<string>(exclude)
  const out: string[] = []
  for (const token of tokens) {
    const addr = extractAddress(token).toLowerCase()
    if (!addr || seen.has(addr)) continue
    seen.add(addr)
    out.push(token)
  }
  return out
}

// A person on the thread who has a knowledge note. Mirrors the
// `meeting-prep:resolve` IPC response (people only — orgs are ignored here).
type ThreadPersonNote = {
  label: string
  path: string
  role?: string
  organization?: string
}

// Everyone on the thread (from/to/cc across all messages) as resolve-ready
// attendees, deduped by address. `self` marks the connected account so the
// resolver skips the user's own note.
function collectThreadParticipants(thread: GmailThread, selfEmail: string): { email?: string; displayName?: string; self?: boolean }[] {
  const seen = new Set<string>()
  const out: { email?: string; displayName?: string; self?: boolean }[] = []
  const self = selfEmail.trim().toLowerCase()
  for (const message of thread.messages) {
    const tokens = [
      ...(message.from ? [message.from] : []),
      ...splitAddresses(message.to),
      ...splitAddresses(message.cc),
    ]
    for (const token of tokens) {
      const address = extractAddress(token).trim()
      const email = address.includes('@') ? address.toLowerCase() : ''
      if (!email || seen.has(email)) continue
      seen.add(email)
      const named = token.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/)
      out.push({
        email,
        displayName: named?.[1]?.trim() || undefined,
        self: self !== '' && email === self,
      })
    }
  }
  return out
}

// Compute the To / Cc recipients for a reply, reply-all, or forward, excluding "me".
function buildRecipients(
  mode: ComposeMode,
  thread: GmailThread,
  selfEmail: string,
): { to: string[]; cc: string[] } {
  if (mode === 'forward') return { to: [], cc: [] }
  // Editing an existing draft: recipients are whatever the draft already has.
  if (mode === 'draft') {
    const draftMsg = latestMessage(thread)
    return { to: splitAddresses(draftMsg?.to), cc: splitAddresses(draftMsg?.cc) }
  }

  const latest = latestMessage(thread)
  const self = selfEmail.toLowerCase()
  const fromAddr = latest?.from ? extractAddress(latest.from).toLowerCase() : ''
  const iAmSender = Boolean(self) && fromAddr === self

  // If my own message is the latest, reply to whoever I sent it to; otherwise reply to the sender.
  const rawTo = iAmSender ? splitAddresses(latest?.to) : (latest?.from ? [latest.from] : [])
  const ccPool = iAmSender
    ? splitAddresses(latest?.cc)
    : [...splitAddresses(latest?.to), ...splitAddresses(latest?.cc)]

  const selfSet = new Set<string>(self ? [self] : [])
  const to = dedupeRecipients(rawTo, selfSet)
  if (iAmSender && to.length === 0 && self && rawTo.some((token) => extractAddress(token).toLowerCase() === self)) {
    to.push(self)
  }

  if (mode === 'reply') return { to, cc: [] }

  const ccExclude = new Set<string>(selfSet)
  for (const token of to) ccExclude.add(extractAddress(token).toLowerCase())
  const cc = dedupeRecipients(ccPool, ccExclude)
  return { to, cc }
}

// Reply-chain headers (and thread placement) for the outgoing message.
// Replies rebuild the chain from the thread's messages. An edited draft is a
// single-message pseudo-thread whose own Message-ID must never be referenced
// (it dies on send, which would break recipients' threading) — reuse the
// In-Reply-To/References the draft already carries instead. Forwards and new
// messages start fresh.
function threadingHeaders(
  mode: ComposeMode,
  thread: GmailThread | undefined,
): { threadId?: string; inReplyTo?: string; references?: string } {
  if (!thread || mode === 'forward' || mode === 'new') return {}
  if (mode === 'draft') {
    const draftMsg = latestMessage(thread)
    return {
      // Only a reply draft stays on its thread — a standalone draft's
      // threadId is the phantom thread holding just the draft itself.
      threadId: draftMsg?.inReplyToHeader ? thread.threadId : undefined,
      inReplyTo: draftMsg?.inReplyToHeader,
      references: draftMsg?.referencesHeader,
    }
  }
  const messageIds = thread.messages
    .map((m) => m.messageIdHeader)
    .filter((v): v is string => Boolean(v))
  return {
    threadId: thread.threadId,
    inReplyTo: latestMessage(thread)?.messageIdHeader,
    references: messageIds.join(' ') || undefined,
  }
}

// Subject line for a reply ("Re: …") or forward ("Fwd: …"), avoiding double prefixes.
function composeSubject(mode: ComposeMode, rawSubject?: string): string {
  const raw = (rawSubject || '').trim()
  if (mode === 'draft') return raw // keep the draft's own subject verbatim
  if (mode === 'forward') return /^fwd:/i.test(raw) ? raw : `Fwd: ${raw}`.trim()
  return /^re:/i.test(raw) ? raw : `Re: ${raw}`.trim()
}

function buildForwardedContent(thread: GmailThread): string {
  const message = latestMessage(thread)
  if (!message) return ''
  const rows = [
    '---------- Forwarded message ---------',
    message.from ? `From: ${message.from}` : null,
    message.date ? `Date: ${formatFullDate(message.date)}` : null,
    message.subject || thread.subject ? `Subject: ${message.subject || thread.subject}` : null,
    message.to ? `To: ${message.to}` : null,
    message.cc ? `Cc: ${message.cc}` : null,
  ].filter((line): line is string => Boolean(line))
  const body = (message.body || snippet(message.bodyHtml)).trim()
  return [
    '<p></p>',
    '<blockquote>',
    ...rows.map((line) => `<p>${escapeHtml(line)}</p>`),
    body ? `<p>${escapeHtml(body).replace(/\n/g, '<br />')}</p>` : '',
    '</blockquote>',
  ].join('')
}

const PREFETCH_HOVER_MS = 180
const PREFETCH_MAX_IMAGES_PER_THREAD = 12

function extractImageUrls(html: string): string[] {
  const urls: string[] = []
  const re = /<img\b[^>]*\bsrc=["']([^"']+)["']/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const url = match[1]
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      urls.push(url)
    }
  }
  return urls
}

function prefetchThreadImages(thread: GmailThread): void {
  const seen = new Set<string>()
  for (const msg of thread.messages) {
    if (!msg.bodyHtml) continue
    for (const url of extractImageUrls(msg.bodyHtml)) {
      if (seen.has(url)) continue
      seen.add(url)
      if (seen.size > PREFETCH_MAX_IMAGES_PER_THREAD) return
      const img = new Image()
      img.decoding = 'async'
      img.referrerPolicy = 'no-referrer'
      img.src = url
    }
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Convert AI-generated plain text into the simple paragraph HTML the Tiptap
// editor expects (blank lines → paragraphs, single newlines → <br />).
function plainTextToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para.trim()).replace(/\n/g, '<br />')}</p>`)
    .join('')
}

// The email renders in its own document, which inherits none of the app's CSS
// variables: resolve the theme's roles for the appearance the email is drawn
// in and write them in (2026-12-07, consistent-ui theme). A probe carrying the
// appearance's class resolves that palette even when the window is the other.
function emailRoles(appearance: 'light' | 'dark') {
  const probe = document.createElement('div')
  probe.className = appearance
  probe.hidden = true
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const role = (name: string) => style.getPropertyValue(name).trim()
  const roles = {
    body: role('--foreground'),
    link: role('--link'),
    quoteBorder: role('--border'),
    quote: role('--ink-secondary'),
  }
  probe.remove()
  return roles
}

function buildEmailDocument(
  html: string,
  opts: { theme: 'light' | 'dark'; adaptToTheme: boolean },
): string {
  const useDark = opts.theme === 'dark' && opts.adaptToTheme
  // Only opt into the dark color scheme when the email actually adapts to the
  // theme — otherwise Chromium paints the canvas dark under emails that
  // assume a white background.
  const colorScheme = useDark ? 'light dark' : 'light'
  const { body: bodyColor, link: linkColor, quoteBorder, quote: quoteColor } = emailRoles(useDark ? 'dark' : 'light')
  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<meta name="color-scheme" content="${colorScheme}">
<base target="_blank">
<style>
  :root { color-scheme: ${colorScheme}; }
  html, body { margin: 0; padding: 0; }
  body {
    /* Exception (theme): an email's own default, as Gmail renders one; the
       theme's variables don't reach into this iframe. */
    font: 14px/1.6 Arial, sans-serif;
    background: transparent;
    color: ${bodyColor};
    overflow-x: auto;
    overflow-y: hidden;
    word-wrap: break-word;
    padding-bottom: 4px;
    /* Contain the first child's top margin. Without this it collapses through
       <body>, shifting the box down while body.scrollHeight stays short — so
       the height we hand the iframe cuts the last line off. */
    display: flow-root;
  }
  body > *:last-child { margin-bottom: 0; }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; }
  a { color: ${linkColor}; }
  blockquote {
    margin: 0 0 0 6px;
    padding-left: 12px;
    border-left: 2px solid ${quoteBorder};
    color: ${quoteColor};
  }
  .${QUOTED_CLASS} { display: none; }
  [data-show-quotes="true"] .${QUOTED_CLASS} { display: revert; }
</style>
</head><body>${html}</body></html>`
}

// The iframe's stylesheet shows .rb-quoted nodes under this attribute.
function setIframeShowQuotes(iframe: HTMLIFrameElement | null, show: boolean): void {
  const root = iframe?.contentDocument?.documentElement
  if (root) root.dataset.showQuotes = show ? 'true' : ''
}

const QUOTES_KEY_LABEL = isMac ? "⌘'" : "Ctrl+'"

// Whether quoted history shows is the thread's to hold (2026-12-19), so
// Mod+' can flip it for the message under the cursor and folding a message
// does not forget it.
interface MessageBodyProps {
  message: GmailThreadMessage
  threadId: string
  showQuotes: boolean
  onToggleQuotes: () => void
}

function MessageBody(props: MessageBodyProps) {
  const { message } = props
  const isPlainText = !(message.bodyHtml && message.bodyHtml.trim())
  return isPlainText
    ? <PlainTextBody message={message} showQuote={props.showQuotes} onToggleQuote={props.onToggleQuotes} />
    : <HtmlMessageBody {...props} />
}

function PlainTextBody({ message, showQuote, onToggleQuote }: { message: GmailThreadMessage; showQuote: boolean; onToggleQuote: () => void }) {
  const text = (message.body || '(No message body)').trim()
  const { visible, quoted } = splitPlainTextQuote(text)
  return (
    <>
      <div className="gmail-message-plain">
        <pre className="gmail-message-pre">{visible}</pre>
        {quoted && showQuote && <pre className="gmail-message-pre gmail-message-pre-quoted">{quoted}</pre>}
      </div>
      {quoted && (
        <Button
          variant="outline"
          size="xs"
          className="mt-2"
          onClick={onToggleQuote}
          tooltip={`${showQuote ? 'Hide' : 'Show'} quoted text (${QUOTES_KEY_LABEL})`}
          aria-label={showQuote ? 'Hide quoted text' : 'Show quoted text'}
          aria-expanded={showQuote}
        >
          <span>•••</span>
        </Button>
      )}
    </>
  )
}

function HtmlMessageBody({ message, threadId, showQuotes, onToggleQuotes }: MessageBodyProps) {
  const { resolvedTheme } = useTheme()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSavedHeightRef = useRef<number>(message.bodyHeight ?? 0)
  const [height, setHeight] = useState(message.bodyHeight ?? 80)
  // Read by handleLoad so a reload (theme switch rebuilds srcDoc) restores the
  // expanded-quotes state on the fresh document.
  const showQuotesRef = useRef(showQuotes)
  useEffect(() => { showQuotesRef.current = showQuotes }, [showQuotes])

  // Tag the quotes before the iframe ever paints, so quoted history is hidden
  // on the first frame and the height we measure is the collapsed height.
  const { html, hasQuote, styled } = useMemo(() => prepareEmailHtml(message.bodyHtml!), [message.bodyHtml])
  const adaptToTheme = !styled
  const srcDoc = useMemo(
    () => buildEmailDocument(html, { theme: resolvedTheme, adaptToTheme }),
    [html, resolvedTheme, adaptToTheme],
  )

  const handleLoad = useCallback(() => {
    const iframe = iframeRef.current
    const doc = iframe?.contentDocument
    if (!doc?.body) return
    if (showQuotesRef.current) doc.documentElement.dataset.showQuotes = 'true'
    // Clicking into the email body focuses the iframe document, which would
    // otherwise swallow every list/thread shortcut (the parent's document
    // keydown listeners never fire). The sandbox has allow-same-origin but no
    // allow-scripts, so we forward from out here; the listener dies with the
    // document on the next load.
    doc.addEventListener('keydown', (event) => {
      const clone = new KeyboardEvent('keydown', event)
      if (!document.dispatchEvent(clone)) event.preventDefault()
    })
    const measure = () => {
      // Measure off body only. documentElement.scrollHeight stretches to fill
      // the iframe viewport, so once we size the iframe up (e.g. user expanded
      // the quote) it never shrinks back when the body collapses. The body's
      // own padding-bottom + last-child margin reset (see buildEmailDocument)
      // already prevent under-reporting from collapsed bottom margins.
      // A frame with no width isn't laid out (2026-12-20): its 0 would shrink
      // the thread and overwrite the remembered height.
      if (!iframe?.clientWidth) return
      const next = Math.max(40, doc.body.scrollHeight, doc.body.offsetHeight)
      setHeight((current) => (current === next ? current : next))
      if (!message.id) return
      if (Math.abs(next - lastSavedHeightRef.current) < 4) return
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        lastSavedHeightRef.current = next
        void window.ipc.invoke('gmail:saveMessageHeight', {
          threadId,
          messageId: message.id!,
          height: next,
        }).catch(() => { /* Best effort: only the remembered height is lost */ })
      }, 500)
    }
    measure()
    observerRef.current?.disconnect()
    if (typeof ResizeObserver !== 'undefined') {
      observerRef.current = new ResizeObserver(measure)
      observerRef.current.observe(doc.body)
    }
  }, [message.id, threadId])

  useEffect(() => { setIframeShowQuotes(iframeRef.current, showQuotes) }, [showQuotes])

  useEffect(() => () => {
    observerRef.current?.disconnect()
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
  }, [])

  return (
    <>
      <iframe
        ref={iframeRef}
        srcDoc={srcDoc}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        title="Email content"
        className={cn('gmail-message-iframe', adaptToTheme && 'gmail-message-iframe-adaptive')}
        style={{ height }}
        onLoad={handleLoad}
      />
      {hasQuote && (
        <Button
          variant="outline"
          size="xs"
          className="mt-2"
          onClick={onToggleQuotes}
          tooltip={`${showQuotes ? 'Hide' : 'Show'} quoted text (${QUOTES_KEY_LABEL})`}
          aria-label={showQuotes ? 'Hide quoted text' : 'Show quoted text'}
          aria-expanded={showQuotes}
        >
          <span>•••</span>
        </Button>
      )}
    </>
  )
}

type ComposeMode = 'reply' | 'replyAll' | 'forward' | 'new' | 'draft'

// Platform-aware modifier: Cmd on macOS, Ctrl on Windows/Linux (App.tsx pattern).

// True when a keyboard event originated in a text-entry context, so
// single-letter shortcuts must stay inert.
function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return Boolean(
    el &&
    (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  )
}

function ComposeToolbarButton({
  editor,
  command,
  isActive,
  label,
  children,
}: {
  editor: Editor
  command: () => void
  isActive: boolean
  label: string
  children: React.ReactNode
}) {
  return (
    <IconButton
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        command()
        editor.chain().focus().run()
      }}
      label={label}
      aria-pressed={isActive}
      tooltip={label}
    >
      {children}
    </IconButton>
  )
}

function ComposeToolbar({ editor, onOpenLink }: { editor: Editor; onOpenLink: () => void }) {
  // Content-sized (no flex-1: a 0 basis always "fits" the current flex line,
  // so the toolbar would never wrap — it would get squeezed until its
  // fixed-size buttons overflowed the neighbors). The inner flex-wrap stacks
  // the buttons if even a full line is too narrow to hold them.
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-l border-border pl-2.5">
      <IconButton
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().undo().run()}
        disabled={!editor.can().undo()}
        label="Undo"
        tooltip="Undo"
      >
        <Undo2 className="size-3.5" />
      </IconButton>
      <IconButton
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().redo().run()}
        disabled={!editor.can().redo()}
        label="Redo"
        tooltip="Redo"
      >
        <Redo2 className="size-3.5" />
      </IconButton>
      <span className="mx-1.5 h-4 w-px bg-border" />
      <ComposeToolbarButton
        editor={editor}
        command={() => editor.chain().focus().toggleBold().run()}
        isActive={editor.isActive('bold')}
        label="Bold"
      >
        <Bold className="size-3.5" />
      </ComposeToolbarButton>
      <ComposeToolbarButton
        editor={editor}
        command={() => editor.chain().focus().toggleItalic().run()}
        isActive={editor.isActive('italic')}
        label="Italic"
      >
        <Italic className="size-3.5" />
      </ComposeToolbarButton>
      <ComposeToolbarButton
        editor={editor}
        command={() => editor.chain().focus().toggleStrike().run()}
        isActive={editor.isActive('strike')}
        label="Strikethrough"
      >
        <Strikethrough className="size-3.5" />
      </ComposeToolbarButton>
      <span className="mx-1.5 h-4 w-px bg-border" />
      <ComposeToolbarButton
        editor={editor}
        command={() => editor.chain().focus().toggleBulletList().run()}
        isActive={editor.isActive('bulletList')}
        label="Bulleted list"
      >
        <List className="size-3.5" />
      </ComposeToolbarButton>
      <ComposeToolbarButton
        editor={editor}
        command={() => editor.chain().focus().toggleOrderedList().run()}
        isActive={editor.isActive('orderedList')}
        label="Numbered list"
      >
        <ListOrdered className="size-3.5" />
      </ComposeToolbarButton>
      <ComposeToolbarButton
        editor={editor}
        command={() => editor.chain().focus().toggleBlockquote().run()}
        isActive={editor.isActive('blockquote')}
        label="Quote"
      >
        <Quote className="size-3.5" />
      </ComposeToolbarButton>
      <span className="mx-1.5 h-4 w-px bg-border" />
      <IconButton
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onOpenLink}
        label="Link"
        aria-pressed={editor.isActive('link')}
        tooltip="Link"
      >
        <LinkIcon className="size-3.5" />
      </IconButton>
    </div>
  )
}

type ContactSuggestion = {
  name: string
  email: string
}

function formatContactToken(c: ContactSuggestion): string {
  return c.name ? `${c.name} <${c.email}>` : c.email
}


function contactInitial(c: ContactSuggestion): string {
  const src = (c.name || c.email).trim()
  return (src[0] || '?').toUpperCase()
}

// Renders a string with the matched substring wrapped in <mark>.
function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>
  const lower = text.toLowerCase()
  const q = query.toLowerCase()
  const idx = lower.indexOf(q)
  if (idx < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-transparent p-0 font-bold text-inherit">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  )
}

function RecipientField({
  label,
  value,
  onChange,
  autoFocus,
  trailing,
  focusSignal,
}: {
  label: string
  value: string[]
  onChange: (next: string[]) => void
  autoFocus?: boolean
  trailing?: React.ReactNode
  /** Bump to move focus into this field (e.g. after a Cc/Bcc shortcut). */
  focusSignal?: number
}) {
  const [draft, setDraft] = useState('')
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [isFocused, setIsFocused] = useState(false)
  const [queryShown, setQueryShown] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const queryTokenRef = useRef(0)

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus()
  }, [focusSignal])

  const excludeEmails = useMemo(
    () => value.map((token) => extractAddress(token).toLowerCase()).filter(Boolean),
    [value],
  )

  // Debounced contact search — only runs when the user has actually typed
  // something. An emptied draft closes the menu via the onChange handler (and
  // commit() clears it after a pick); here we just invalidate in-flight
  // queries so a stale response can't reopen it.
  useEffect(() => {
    const trimmed = draft.trim()
    if (!isFocused || !trimmed) {
      queryTokenRef.current++
      return
    }
    const token = ++queryTokenRef.current
    const timer = window.setTimeout(async () => {
      try {
        const result = (await window.ipc.invoke('gmail:searchContacts', {
          query: draft,
          limit: 8,
          excludeEmails,
        })) as { contacts?: ContactSuggestion[] } | undefined
        if (token !== queryTokenRef.current) return
        setSuggestions(result?.contacts ?? [])
        setQueryShown(trimmed)
        setActiveIndex(0)
      } catch {
        if (token !== queryTokenRef.current) return
        setSuggestions([])
      }
    }, 60)
    return () => window.clearTimeout(timer)
  }, [draft, isFocused, excludeEmails])

  // Keep the active row scrolled into view during keyboard navigation.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const node = list.children[activeIndex] as HTMLElement | undefined
    node?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, suggestions])

  const commit = (raw: string) => {
    const additions = splitAddresses(raw)
    if (additions.length === 0) return
    onChange(dedupeRecipients([...value, ...additions], new Set()))
    setDraft('')
    setSuggestions([])
  }

  const pickSuggestion = (c: ContactSuggestion) => {
    commit(formatContactToken(c))
    // Keep focus in the input so the user can keep typing more recipients.
    inputRef.current?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const hasSuggestions = suggestions.length > 0
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      // Cmd/Ctrl+Enter is "send" — commit any half-typed address on the way
      // and let the event bubble to the composer's send handler.
      if (draft.trim()) commit(draft)
      return
    }
    if (event.key === 'ArrowDown' && hasSuggestions) {
      event.preventDefault()
      setActiveIndex((i) => (i + 1) % suggestions.length)
      return
    }
    if (event.key === 'ArrowUp' && hasSuggestions) {
      event.preventDefault()
      setActiveIndex((i) => (i - 1 + suggestions.length) % suggestions.length)
      return
    }
    if (event.key === 'Escape' && hasSuggestions) {
      event.preventDefault()
      event.stopPropagation()
      setSuggestions([])
      return
    }
    if (event.key === 'Enter' || (event.key === 'Tab' && hasSuggestions)) {
      // Prefer the highlighted suggestion when one is present.
      if (hasSuggestions) {
        event.preventDefault()
        pickSuggestion(suggestions[activeIndex])
        return
      }
      if (event.key === 'Enter' && draft.trim()) {
        event.preventDefault()
        commit(draft)
        return
      }
    }
    if (event.key === ',' || event.key === ';') {
      if (draft.trim()) {
        event.preventDefault()
        commit(draft)
      }
      return
    }
    if (event.key === 'Backspace' && !draft && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }

  const showSuggestions = isFocused && suggestions.length > 0

  return (
    <div
      className="flex items-start gap-2 border-b border-border px-3 py-1.5 text-base"
      data-suggestions-open={showSuggestions || undefined}
    >
      <span className="min-w-7 pt-1.5 text-muted-foreground">{label}</span>
      <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1" ref={fieldRef}>
        {value.map((token, index) => (
          <span
            key={`${token}-${index}`}
            className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-muted pl-2 pr-1 text-sm text-foreground"
            title={extractAddress(token)}
          >
            <span className="max-w-[240px] truncate">{recipientLabel(token)}</span>
            <IconButton
              size="xs"
              label={`Remove ${extractAddress(token)}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChange(value.filter((_, idx) => idx !== index))}
            >
              <X />
            </IconButton>
          </span>
        ))}
        <Input
          ref={inputRef}
          variant="bare"
          className="min-w-[80px] flex-1 text-base"
          value={draft}
          onChange={(event) => {
            const next = event.target.value
            setDraft(next)
            if (!next.trim()) setSuggestions([])
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            // Defer so a mousedown on a suggestion can pick it before the menu closes.
            window.setTimeout(() => {
              setIsFocused(false)
              if (inputRef.current && draft.trim() && document.activeElement !== inputRef.current) {
                commit(draft)
              }
            }, 80)
          }}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text')
            if (text && /[,;\n]/.test(text)) {
              event.preventDefault()
              commit(text)
            }
          }}
        />
        {showSuggestions && (
          <Card
            asChild
            variant="floating"
            size="none"
            className="absolute left-0 top-[calc(100%+6px)] z-30 m-0 max-h-[296px] w-max min-w-[280px] max-w-[min(440px,100%)] list-none overflow-y-auto overscroll-contain p-2"
          >
            {/* Exception (kit/command): a combobox under the To field; the field keeps focus and drives it with the arrow keys. */}
            <ul role="listbox" ref={listRef}>
              {suggestions.map((c, idx) => {
                return (
                  <li
                    key={c.email}
                    role="option"
                    aria-selected={idx === activeIndex}
                    className={cn(
                      'flex cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-base transition-colors',
                      idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent'
                    )}
                    onMouseDown={(event) => {
                      // Prevent input blur before click fires.
                      event.preventDefault()
                      pickSuggestion(c)
                    }}
                    onMouseEnter={() => setActiveIndex(idx)}
                  >
                    <span
                      className="inline-flex size-6 flex-none items-center justify-center rounded-full text-sm font-semibold uppercase text-on-color"
                      style={{ background: avatarColor(c.email) }}
                      aria-hidden="true"
                    >
                      {contactInitial(c)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className="truncate font-medium">
                        <HighlightedText text={c.name || c.email} query={queryShown} />
                      </span>
                      {c.name && (
                        <span className="mt-0.5 truncate text-sm text-muted-foreground">
                          <HighlightedText text={c.email} query={queryShown} />
                        </span>
                      )}
                    </span>
                  </li>
                )
              })}
            </ul>
          </Card>
        )}
      </div>
      {trailing && <div className="flex-none pt-1.5">{trailing}</div>}
    </div>
  )
}

const AI_GENERATE_SYSTEM =
  'You write complete emails. Given an instruction, produce a subject line and a body. ' +
  'Respond in EXACTLY this format and nothing else:\n' +
  'Subject: <a concise, specific subject line>\n' +
  '\n' +
  '<the email body as plain text>\n' +
  'Do not use markdown. Do not add any commentary, labels, or surrounding quotes. ' +
  'When recipient names are provided, address them naturally (e.g. "Hi <first name>,"). ' +
  'When the sender\'s first name is provided, sign off with that first name only; otherwise omit the sign-off name ' +
  '(never write a placeholder like "[Your Name]").'

const AI_REWRITE_SYSTEM =
  'You rewrite emails. Given the current subject and body plus an edit instruction, ' +
  'produce the revised subject line and body. Keep the subject if it still fits, or ' +
  'refine it so it matches the rewritten body. Respond in EXACTLY this format and nothing else:\n' +
  'Subject: <the subject line>\n' +
  '\n' +
  '<the rewritten email body as plain text>\n' +
  'Do not use markdown. Do not add any commentary, labels, or surrounding quotes. ' +
  'Preserve the existing sign-off; do not invent placeholder names like "[Your Name]".'

// Split AI output of the form "Subject: …\n\n<body>" into its parts. If no
// subject line is present, the whole text is treated as the body.
function parseGeneratedEmail(text: string): { subject: string | null; body: string } {
  const match = text.match(/^\s*Subject:\s*(.+?)(?:\r?\n|$)/i)
  if (match) {
    const subject = match[1].trim()
    const body = text.slice(match.index! + match[0].length).replace(/^\s+/, '')
    return { subject, body }
  }
  return { subject: null, body: text }
}

function firstNameFromDisplayName(name: string): string {
  const trimmed = name.trim().replace(/^["']|["']$/g, '')
  return trimmed.split(/\s+/)[0] || ''
}

// Guarantee the sender's first name signs off the email. If the model already
// ended with the name (e.g. "Best,\nHarsh"), leave it; otherwise append it.
function ensureSignature(body: string, name: string): string {
  const signer = name.trim()
  if (!signer) return body
  const trimmed = body.replace(/\s+$/, '')
  // Check the last couple of lines so we don't double up an existing sign-off.
  const tail = trimmed.split('\n').slice(-2).join('\n').toLowerCase()
  if (tail.includes(signer.toLowerCase())) return trimmed
  return `${trimmed}\n\n${signer}`
}

const TONE_PRESETS: Array<{ key: string; label: string; instruction: string }> = [
  { key: 'formal', label: 'Formal', instruction: 'Rewrite this email to be more formal and professional.' },
  { key: 'casual', label: 'Casual', instruction: 'Rewrite this email to be more casual and friendly.' },
  { key: 'shorter', label: 'Shorter', instruction: 'Rewrite this email to be more concise, keeping the key points.' },
  { key: 'longer', label: 'Longer', instruction: 'Rewrite this email to be more detailed and thorough.' },
]

// Debounce before autosaving the composer to a Gmail draft after the last edit.
const DRAFT_AUTOSAVE_MS = 1500

// Shape of the gmail:saveDraft request, kept here so we can stash a snapshot in
// a ref for the close/unmount flush without re-reading a torn-down editor.
type DraftPayload = {
  draftId?: string
  threadId?: string
  to?: string
  cc?: string
  bcc?: string
  subject: string
  bodyHtml: string
  bodyText: string
  inReplyTo?: string
  references?: string
  attachments?: Array<{ filename: string; mimeType: string; contentBase64: string }>
}

// Composer for replies, forwards, and (mode 'new') from-scratch emails. With a
// thread it renders as an inline card under the thread; in 'new' mode it has no
// thread and renders as a centered modal with the AI writing bar.
const ComposeBox = memo(function ComposeBox({
  mode,
  thread,
  selfEmail = '',
  onClose,
  outboxQueueId,
  initialAttachments,
  initialTo,
}: {
  mode: ComposeMode
  thread?: GmailThread
  /** A new message's To (2026-12-20): the contact drawer's Email button. */
  initialTo?: string[]
  selfEmail?: string
  onClose: () => void
  /** Editing a queued message from the outbox: sending replaces that item. */
  outboxQueueId?: string
  /** The queued message's files, so editing it doesn't drop them. */
  initialAttachments?: Array<{ filename: string; mimeType: string; contentBase64: string }>
}) {
  const isNew = mode === 'new'
  // Drafts and new messages share the full-modal layout (subject line, AI bar).
  const isModal = isNew || mode === 'draft'
  const initialRecipients = useMemo(
    () => (thread ? buildRecipients(mode, thread, selfEmail) : { to: initialTo ?? [], cc: [] }),
    // initialTo is read once, like the rest of the opening recipients.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, thread, selfEmail],
  )

  const [toList, setToList] = useState<string[]>(initialRecipients.to)
  const [ccList, setCcList] = useState<string[]>(initialRecipients.cc)
  const [bccList, setBccList] = useState<string[]>([])
  const [showCc, setShowCc] = useState<boolean>(initialRecipients.cc.length > 0)
  const [showBcc, setShowBcc] = useState<boolean>(false)
  // Bumped by the Cc/Bcc shortcuts so the freshly revealed field grabs focus.
  const [ccFocusSignal, setCcFocusSignal] = useState(0)
  const [bccFocusSignal, setBccFocusSignal] = useState(0)
  const [subject, setSubject] = useState<string>(() => (thread ? composeSubject(mode, thread.subject) : ''))
  const modeLabel = mode === 'draft' ? 'Draft' : isNew ? 'New message' : mode === 'forward' ? 'Forward' : mode === 'replyAll' ? 'Reply All' : 'Reply'

  const initialContent = useMemo(() => {
    if (!thread) return ''
    if (mode === 'forward') return buildForwardedContent(thread)
    // For a saved draft, reopen the exact HTML we stored so formatting survives.
    if (mode === 'draft') {
      const draftMsg = latestMessage(thread)
      if (draftMsg?.bodyHtml) return draftMsg.bodyHtml
    }
    // Gmail-side draft (user's own work) wins over the AI-generated draft.
    const source = stripQuotedReplyText(thread.gmail_draft || thread.draft_response || '')
    if (!source) return ''
    return source
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br />')}</p>`)
      .join('')
  }, [mode, thread])

  // Ref so the Tiptap keydown handler (captured once at editor creation)
  // always calls the latest send closure; assigned below sendInGmail.
  const sendRef = useRef<() => void>(() => {})
  // Escape in the body (2026-12-18): ProseMirror's base keymap takes Escape
  // (select parent node), so it never reached the inline composer's close.
  // That was rare while the body needed a click; with `r` focusing it, it is
  // every reply. True when the composer handled it.
  const escapeRef = useRef<() => boolean>(() => false)
  // Schedule send (2026-12-18): Mod+Shift+Enter or the Schedule button opens
  // the picker; the Tiptap key handler reaches it through this ref.
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const scheduleRef = useRef<() => void>(() => {})
  // "Remind me if no reply" (2026-12-19): chosen here, set once the message
  // has gone and its thread id is known (core knowledge/email/reminders.ts).
  // Mod+Shift+R or the Remind button opens the picker.
  const [reminder, setReminder] = useState<ReminderChoice | null>(null)
  const [reminderTrigger, setReminderTrigger] = useState<ReminderTrigger>('no_reply')
  const [reminderOpen, setReminderOpen] = useState(false)

  // Snippets (2026-12-18): `;` at the start of a word, Mod+; anywhere in the
  // composer, or the toolbar button opens the palette. A `;` that opened it
  // and picked nothing is typed after all, so a leading semicolon still works.
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const snippetTriggerRef = useRef<'semicolon' | 'other'>('other')
  const openSnippets = useCallback((trigger: 'semicolon' | 'other') => {
    snippetTriggerRef.current = trigger
    setSnippetsOpen(true)
  }, [])

  // True once Write-with-AI produced a draft in this composer; sent with email_sent.
  const aiUsedRef = useRef(false)

  useEffect(() => {
    analytics.emailComposeOpened(mode)
  }, [mode])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false }),
      Link.configure({ openOnClick: false, autolink: true }),
      Placeholder.configure({
        placeholder: isModal || mode === 'forward' ? 'Write a message…' : 'Write your reply…',
      }),
    ],
    editorProps: {
      attributes: { class: 'compose-content' },
      handleKeyDown: (view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.shiftKey) {
          sendRef.current()
          return true
        }
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && event.shiftKey) {
          scheduleRef.current()
          return true
        }
        if (event.key === 'Escape' && escapeRef.current()) return true
        if (event.key === ';' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
          const { $from, empty } = view.state.selection
          if (empty && semicolonOpensSnippets($from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc'))) {
            openSnippets('semicolon')
            return true
          }
        }
        return false
      },
    },
    content: initialContent,
    // `r` and `a` (2026-12-18): the reply body takes the cursor at once, so
    // typing starts with no click. New mail and forwards start in To instead.
    autofocus: mode === 'reply' || mode === 'replyAll' ? 'start' : false,
  })

  const [linkOpen, setLinkOpen] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const savedSelectionRef = useRef<{ from: number; to: number } | null>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)

  const openLink = () => {
    if (!editor) return
    const { from, to: selTo } = editor.state.selection
    savedSelectionRef.current = { from, to: selTo }
    const existing = editor.getAttributes('link').href as string | undefined
    setLinkUrl(existing || 'https://')
    setLinkOpen(true)
  }

  useEffect(() => {
    if (!linkOpen) return
    const id = window.setTimeout(() => linkInputRef.current?.select(), 0)
    return () => window.clearTimeout(id)
  }, [linkOpen])

  const applyLink = () => {
    if (!editor) {
      setLinkOpen(false)
      return
    }
    const sel = savedSelectionRef.current
    setLinkOpen(false)
    if (!sel) return
    const trimmed = linkUrl.trim()
    if (!trimmed || trimmed === 'https://') {
      editor.chain().focus().setTextSelection(sel).extendMarkRange('link').unsetLink().run()
      return
    }
    const href = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    editor.chain().focus().setTextSelection(sel).extendMarkRange('link').setLink({ href }).run()
  }

  const cancelLink = () => {
    setLinkOpen(false)
    const sel = savedSelectionRef.current
    if (editor && sel) editor.chain().focus().setTextSelection(sel).run()
  }

  // The signed-in account's display name, used to sign off AI-generated emails.
  // Loaded in every mode (new, reply, forward) since the AI writer is available
  // throughout and needs a name to sign off with.
  const [selfName, setSelfName] = useState<string>('')
  const selfFirstName = useMemo(() => firstNameFromDisplayName(selfName), [selfName])
  useEffect(() => {
    let cancelled = false
    window.ipc.invoke('gmail:getAccountName', {})
      .then((res) => { if (!cancelled && res?.name) setSelfName(res.name) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const [aiPrompt, setAiPrompt] = useState('')
  const [generating, setGenerating] = useState(false)
  // Once a draft has been generated, show a follow-up bar for iterative edits
  // ("add a line about…", "remove the last paragraph", etc.). It hides again if
  // the draft is emptied (e.g. undone), tracked via hasContent below.
  const [hasGenerated, setHasGenerated] = useState(false)
  const [hasContent, setHasContent] = useState(false)

  // Keep hasContent in sync with the editor across typing, undo/redo, and clears.
  useEffect(() => {
    if (!editor) return
    const sync = () => setHasContent(!editor.isEmpty)
    sync()
    editor.on('update', sync)
    return () => { editor.off('update', sync) }
  }, [editor])

  // Clearing the body reverts the AI control to its "Write" state and drops the
  // generated subject, so an emptied composer behaves like a fresh one. The
  // hasGenerated guard avoids wiping a subject typed before any generation.
  useEffect(() => {
    if (hasGenerated && !hasContent) {
      setHasGenerated(false)
      setSubject('')
    }
  }, [hasGenerated, hasContent])

  const runAi = async (instruction: string, aiMode: 'generate' | 'rewrite') => {
    if (!editor || generating) return
    const current = editor.getText().trim()
    let prompt: string
    let system: string
    if (aiMode === 'generate') {
      if (!instruction.trim()) { toast.error('Describe what to write.'); return }
      system = AI_GENERATE_SYSTEM
      const ctx: string[] = []
      // When replying or forwarding, give the model the thread it's responding
      // to (oldest first) so the draft is on-topic and references the right
      // points. New emails have no thread and skip this.
      if (thread) {
        const threadText = thread.messages
          .map((message, index) => {
            const header = message.from ? `From: ${message.from}\n` : ''
            return `--- Message ${index + 1} ---\n${header}${(message.body || '').trim()}`
          })
          .join('\n\n')
        ctx.push(`This is a ${modeLabel.toLowerCase()} to the following email thread (oldest first):\n${threadText}`)
      }
      // Use the recipients' names (from the contacts picker) so the AI can
      // address them naturally; fall back to the address when there's no name.
      const recipientNames = toList
        .map((token) => {
          const name = extractName(token)
          return name && name !== 'Unknown' ? name : extractAddress(token)
        })
        .filter(Boolean)
      if (recipientNames.length) ctx.push(`Recipient(s): ${recipientNames.join(', ')}`)
      if (selfFirstName) ctx.push(`Sender's first name (sign off as this): ${selfFirstName}`)
      if (isNew && subject.trim()) ctx.push(`Desired subject hint: ${subject.trim()}`)
      if (current) ctx.push(`Existing draft (revise or build on it):\n${current}`)
      prompt = `${ctx.length ? ctx.join('\n') + '\n\n' : ''}Instruction: ${instruction.trim()}`
    } else {
      if (!instruction.trim()) { toast.error('Describe the edit to make.'); return }
      if (!current) { toast.error('Write something first.'); return }
      system = AI_REWRITE_SYSTEM
      const subjectLine = subject.trim() ? `Subject: ${subject.trim()}\n\n` : ''
      prompt = `Instruction: ${instruction}\n\n---\n${subjectLine}${current}`
    }

    setGenerating(true)
    try {
      // The user's standing email-agent instructions steer this writer too —
      // otherwise "keep drafts short, sign off with X" would apply to the
      // auto-drafted replies but silently not to the Write-with-AI bar.
      try {
        const { instructions } = await window.ipc.invoke('gmail:getEmailInstructions', {})
        if (instructions.trim()) {
          system = `${system}\n\nThe user's standing email preferences — follow any that concern how emails should be written (tone, length, sign-off, what not to write):\n${instructions.trim()}`
        }
      } catch { /* draft without them */ }
      // Draft through Copilot: no model override, so the backend resolves the
      // same default model/provider the Copilot chat uses (models.json).
      const res = await window.ipc.invoke('llm:generate', { prompt, system })
      if (res.error || !res.text) {
        toast.error(res.error || 'No text was generated.')
        return
      }
      // Replace via a tracked transaction (selectAll + insertContent) so the AI
      // draft lands in the editor's undo history and the toolbar's Undo reverts it.
      aiUsedRef.current = true
      analytics.emailAiDraftGenerated(aiMode)
      if (aiMode === 'generate') {
        const { subject: generatedSubject, body } = parseGeneratedEmail(res.text)
        // Only new emails take the AI's subject; replies/forwards keep their
        // derived "Re:"/"Fwd:" subject (and don't expose a subject field).
        if (generatedSubject && isNew) setSubject(generatedSubject)
        // Always sign off with the account first name, even if the model omitted it.
        const signed = ensureSignature(body, selfFirstName)
        editor.chain().focus().selectAll().insertContent(plainTextToHtml(signed)).run()
        setHasGenerated(true)
      } else {
        // Rewrites also regenerate the subject so it stays in sync with the body —
        // but only for new emails, to preserve a reply/forward's threaded subject.
        const { subject: rewrittenSubject, body } = parseGeneratedEmail(res.text)
        if (rewrittenSubject && isNew) setSubject(rewrittenSubject)
        editor.chain().focus().selectAll().insertContent(plainTextToHtml(body)).run()
      }
    } catch (err) {
      toast.error(`Generation failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setGenerating(false)
    }
  }

  // The single Write/Edit bar: generate a fresh draft until one exists, then
  // switch to rewriting it. Clears the prompt after a run kicks off.
  const runAiBar = async () => {
    await runAi(aiPrompt, hasGenerated ? 'rewrite' : 'generate')
    setAiPrompt('')
  }

  // Attachments staged for this message. contentBase64 is the raw file bytes,
  // read in the renderer; the main process wraps them into the MIME on send.
  const [attachments, setAttachments] = useState<
    Array<{ id: string; filename: string; mimeType: string; size: number; contentBase64: string }>
  >(() => (initialAttachments ?? []).map((a, i) => ({
    ...a, id: `outbox-${i}-${a.filename}`, size: Math.floor((a.contentBase64.replace(/=+$/, '').length * 3) / 4),
  })))
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Gmail rejects messages over ~25MB; base64 inflates bytes by ~33%.
  const MAX_TOTAL_BYTES = MAX_ATTACHMENT_BYTES

  // Read a file's bytes as raw base64 (the part after the data: URL prefix).
  const readAsBase64 = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error ?? new Error('read failed'))
      reader.onload = () => {
        const result = String(reader.result)
        const comma = result.indexOf(',')
        resolve(comma >= 0 ? result.slice(comma + 1) : result)
      }
      reader.readAsDataURL(file)
    })

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const staged: typeof attachments = []
    for (const file of Array.from(files)) {
      try {
        staged.push({
          id: `${file.name}-${file.size}-${file.lastModified}`,
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          contentBase64: await readAsBase64(file),
        })
      } catch {
        toast.error(`Could not read ${file.name}.`)
      }
    }
    setAttachments((prev) => {
      const merged = [...prev]
      for (const item of staged) {
        if (!merged.some((a) => a.id === item.id)) merged.push(item)
      }
      const total = merged.reduce((sum, a) => sum + a.size, 0)
      if (total > MAX_TOTAL_BYTES) {
        toast.error('Attachments exceed the 25MB limit.')
        return prev
      }
      return merged
    })
  }

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }

  // Drop files anywhere on the composer to attach them (2026-12-19). Capture
  // phase, so the editor never inserts a dropped file itself. A counter, as
  // dragenter / dragleave fire for every child the pointer crosses.
  const [dragDepth, setDragDepth] = useState(0)
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const dropProps = {
    onDragEnterCapture: (e: React.DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragDepth((d) => d + 1) } },
    onDragLeaveCapture: (e: React.DragEvent) => { if (hasFiles(e)) setDragDepth((d) => Math.max(0, d - 1)) },
    onDragOverCapture: (e: React.DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } },
    onDropCapture: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      setDragDepth(0)
      void addFiles(e.dataTransfer.files)
    },
  }
  const dropOverlay = dragDepth > 0 && (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-ring bg-background/85 text-base font-medium text-foreground">
      <Paperclip className="mr-2 size-4" />Drop to attach
    </div>
  )

  // ── Draft autosave ─────────────────────────────────────────────────────────
  // Keep a real Gmail draft in sync with the composer while the user types
  // (debounced) and flush a final save on close, so closing keeps the work in
  // Gmail's Drafts folder (synced to every device) instead of discarding it.
  // Empty/whitespace drafts are skipped. The core saveThreadDraft reuses an
  // existing thread draft and tracks the id so edits update in place.
  // Seeded when editing an existing draft so the first save updates it in place.
  const draftIdRef = useRef<string | undefined>(thread?.draftId)
  const lastPayloadRef = useRef<DraftPayload | null>(null)
  const savingRef = useRef(false)        // a saveDraft IPC is in flight
  const pendingRef = useRef(false)        // edits arrived mid-flight; save once more
  const sentRef = useRef(false)           // suppress autosave after a successful send
  const discardedRef = useRef(false)      // suppress autosave after discard
  const closedRef = useRef(false)         // close already handled; skip unmount flush
  const dirtyRef = useRef(false)          // user has edited since open
  const fieldsMounted = useRef(false)     // skip the field effect's initial run
  const autosaveTimer = useRef<number | null>(null)
  const saveDraftNowRef = useRef<() => Promise<void>>(undefined)

  const buildDraftPayload = useCallback((): DraftPayload | null => {
    if (!editor || editor.isDestroyed) return null
    const text = editor.getText().trim()
    if (!text) return null // skip empty/whitespace drafts
    const html = editor.getHTML()
    const { threadId, inReplyTo, references } = threadingHeaders(mode, thread)
    return {
      draftId: draftIdRef.current,
      threadId,
      to: toList.join(', '),
      cc: ccList.length ? ccList.join(', ') : undefined,
      bcc: bccList.length ? bccList.join(', ') : undefined,
      subject: subject.trim() || (thread ? composeSubject(mode, thread.subject) : ''),
      bodyHtml: html,
      bodyText: text,
      inReplyTo,
      references,
      attachments: attachments.length
        ? attachments.map(({ filename, mimeType, contentBase64 }) => ({ filename, mimeType, contentBase64 }))
        : undefined,
    }
  }, [editor, thread, mode, toList, ccList, bccList, subject, attachments])

  const saveDraftNow = useCallback(async () => {
    if (sentRef.current || discardedRef.current) return
    if (savingRef.current) { pendingRef.current = true; return }
    const payload = lastPayloadRef.current
    if (!payload && !draftIdRef.current) return
    savingRef.current = true
    pendingRef.current = false
    try {
      if (!payload) {
        // The composer was deliberately emptied after edits — mirror Gmail and
        // delete the autosaved draft rather than leaving its stale content.
        const id = draftIdRef.current
        if (id && dirtyRef.current) {
          await window.ipc.invoke('gmail:deleteDraft', { draftId: id })
          // Only forget the id once the delete succeeded (404/410 count as
          // success server-side); a thrown failure keeps it for a retry.
          if (draftIdRef.current === id) draftIdRef.current = undefined
        }
        return
      }
      payload.draftId = draftIdRef.current
      const res = await window.ipc.invoke('gmail:saveDraft', payload)
      if (res?.draftId && !discardedRef.current) draftIdRef.current = res.draftId
    } catch {
      // Autosave is best-effort; a failure just leaves the prior draft in place.
    } finally {
      savingRef.current = false
      // Coalesce edits that landed mid-flight into one more save.
      if (pendingRef.current && !sentRef.current && !discardedRef.current) {
        pendingRef.current = false
        void saveDraftNowRef.current?.()
      }
    }
  }, [])
  useEffect(() => { saveDraftNowRef.current = saveDraftNow }, [saveDraftNow])

  const scheduleAutosave = useCallback(() => {
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    autosaveTimer.current = window.setTimeout(() => { void saveDraftNow() }, DRAFT_AUTOSAVE_MS)
  }, [saveDraftNow])

  // Wait (briefly, capped) for any in-flight autosave to settle so send/discard
  // don't race it into a duplicate or orphaned draft.
  const waitForSaveIdle = useCallback(async () => {
    for (let guard = 0; savingRef.current && guard < 40; guard++) {
      await new Promise((r) => window.setTimeout(r, 50))
    }
  }, [])

  // Autosave on body edits (typing, AI insert, undo/redo).
  useEffect(() => {
    if (!editor) return
    const onUpdate = () => {
      dirtyRef.current = true
      lastPayloadRef.current = buildDraftPayload()
      scheduleAutosave()
    }
    editor.on('update', onUpdate)
    return () => { editor.off('update', onUpdate) }
  }, [editor, buildDraftPayload, scheduleAutosave])

  // Autosave on header edits (recipients, subject, attachments), skipping mount.
  useEffect(() => {
    if (!fieldsMounted.current) { fieldsMounted.current = true; return }
    dirtyRef.current = true
    lastPayloadRef.current = buildDraftPayload()
    scheduleAutosave()
  }, [toList, ccList, bccList, subject, attachments, buildDraftPayload, scheduleAutosave])

  // Safety net: if the composer is torn down without an explicit close (e.g.
  // navigating away), still flush unsaved edits. closedRef guards the common
  // path where handleClose already saved.
  useEffect(() => {
    return () => {
      if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
      if (closedRef.current || sentRef.current || discardedRef.current || savingRef.current) return
      if (!dirtyRef.current) return
      const payload = lastPayloadRef.current
      if (!payload) {
        // Edited down to empty, then torn down — drop the stale draft.
        if (draftIdRef.current) {
          void window.ipc.invoke('gmail:deleteDraft', { draftId: draftIdRef.current }).catch(() => { /* Best effort: a stale empty draft stays in Drafts */ })
        }
        return
      }
      payload.draftId = draftIdRef.current
      void window.ipc.invoke('gmail:saveDraft', payload).catch(failed('Could not save the draft'))
    }
  }, [])

  // Close (X / click-away): keep the draft. Flush a final save when there are
  // unsaved edits. If a save is already in flight it will persist the latest
  // content, so we skip here to avoid creating a duplicate.
  const handleClose = useCallback(() => {
    closedRef.current = true
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    if (!sentRef.current && !discardedRef.current && !savingRef.current && dirtyRef.current) {
      const payload = buildDraftPayload()
      if (payload) {
        payload.draftId = draftIdRef.current
        void window.ipc.invoke('gmail:saveDraft', payload).catch(failed('Could not save the draft'))
      } else if (draftIdRef.current) {
        // Closed with the body edited down to empty — mirror Gmail and drop
        // the autosaved draft instead of keeping its stale content.
        void window.ipc.invoke('gmail:deleteDraft', { draftId: draftIdRef.current }).catch(() => { /* Best effort: a stale empty draft stays in Drafts */ })
      }
    }
    onClose()
  }, [buildDraftPayload, onClose])

  // Discard: delete the autosaved draft (if any), then close.
  const handleDiscard = useCallback(() => {
    discardedRef.current = true
    closedRef.current = true
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    void (async () => {
      await waitForSaveIdle()
      const id = draftIdRef.current
      if (id) await window.ipc.invoke('gmail:deleteDraft', { draftId: id }).catch(failed('Could not discard the draft'))
    })()
    onClose()
  }, [onClose, waitForSaveIdle])

  const [sending, setSending] = useState(false)
  const sendInGmail = async () => {
    if (!editor || sending) return
    const html = editor.getHTML()
    const text = editor.getText().trim()
    if (!text) {
      toast.error(isNew ? 'Message is empty.' : 'Draft is empty.')
      return
    }

    if (toList.length === 0) {
      toast.error('Add at least one recipient.')
      return
    }

    const { threadId, inReplyTo, references } = threadingHeaders(mode, thread)

    // Stop autosave from racing the send (it would leave an orphaned draft), and
    // let any in-flight save settle so we know the draft id to clean up.
    sentRef.current = true
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    setSending(true)
    await waitForSaveIdle()
    try {
      // Through the outbox (2026-12-19): sent at once when it can be; offline
      // or a temporary failure queues it on this machine (core
      // knowledge/email/outbox.ts) and the composer closes, the words safe.
      const sentAt = new Date()
      const reminderAfterMs = reminder ? reminderTime(reminder, sentAt).getTime() - sentAt.getTime() : 0
      const result = await window.ipc.invoke('gmail:outboxSend', {
        payload: {
          threadId,
          to: toList.join(', '),
          cc: ccList.length ? ccList.join(', ') : undefined,
          bcc: bccList.length ? bccList.join(', ') : undefined,
          subject: subject.trim() || (thread ? composeSubject(mode, thread.subject) : '(No subject)'),
          bodyHtml: html,
          bodyText: text,
          inReplyTo,
          references,
          attachments: attachments.length
            ? attachments.map(({ filename, mimeType, contentBase64 }) => ({ filename, mimeType, contentBase64 }))
            : undefined,
        },
        draftId: draftIdRef.current,
        reminder: reminder && reminderAfterMs > 0 ? { afterMs: reminderAfterMs, trigger: reminderTrigger } : undefined,
        offline: typeof navigator !== 'undefined' && navigator.onLine === false,
        replaces: outboxQueueId,
      })
      if (result.status === 'failed' || (result.status !== 'queued' && result.error)) {
        sentRef.current = false // allow autosave to resume on a failed send
        analytics.emailSendFailed()
        toast.error(`Send failed: ${result.error ?? 'unknown error'}`)
        return
      }
      if (result.status === 'queued') {
        // The mailbox draft stays until the queued copy goes; core deletes it then.
        if (!reminder && (mode === 'reply' || mode === 'replyAll') && thread?.reminderDueAt) {
          void window.ipc.invoke('gmail:clearReminder', { threadId: thread.threadId }).catch(() => { /* Best effort: it shows again, and can be dismissed */ })
        }
        toast(navigator.onLine === false
          ? 'Queued. It sends when you’re back online.'
          : 'Couldn’t reach the mail server. Queued, and retrying on its own.')
        closedRef.current = true
        onClose()
        return
      }
      analytics.emailSent({ mode, hasAttachments: attachments.length > 0, aiAssisted: aiUsedRef.current })
      const reminderNote = await afterSend(result.threadId ?? threadId, sentAt)
      // Gmail only auto-cleans drafts on a threaded send; remove any draft we
      // autosaved for a brand-new message so it doesn't linger after sending.
      const leftover = draftIdRef.current
      if (leftover) {
        draftIdRef.current = undefined
        void window.ipc.invoke('gmail:deleteDraft', { draftId: leftover }).catch(() => { /* Best effort: the message is sent; a leftover draft stays in Drafts */ })
      }
      toast.success(reminderNote ? `Sent. ${reminderNote}` : 'Sent.')
      closedRef.current = true
      onClose()
    } catch (err) {
      sentRef.current = false
      analytics.emailSendFailed()
      toast.error(`Send failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSending(false)
    }
  }
  // After a send: set the chosen reminder, or, when this was the follow-up a
  // due reminder asked for, settle it. Returns what the toast should add.
  const afterSend = async (sentThreadId: string | undefined, sentAt: Date): Promise<string | null> => {
    const isReply = mode === 'reply' || mode === 'replyAll'
    if (!reminder) {
      if (isReply && thread?.reminderDueAt) {
        await window.ipc.invoke('gmail:clearReminder', { threadId: thread.threadId }).catch(() => { /* Best effort: it shows again, and can be dismissed */ })
      }
      return null
    }
    if (!sentThreadId) return 'The reminder could not be set: the thread is not known yet.'
    const remindAt = reminderTime(reminder, sentAt)
    try {
      const res = await window.ipc.invoke('gmail:setReminder', {
        threadId: sentThreadId,
        remindAt: remindAt.toISOString(),
        trigger: reminderTrigger,
        thread: isReply && thread ? thread : undefined,
        sent: { to: toList.join(', '), cc: ccList.length ? ccList.join(', ') : undefined, subject: subject.trim() || (thread ? composeSubject(mode, thread.subject) : '(No subject)'), bodyText: editor?.getText().trim() ?? '' },
      })
      if (!res.ok) return `The reminder could not be set: ${res.error ?? 'unknown error'}`
      analytics.emailReminderSet('composer')
      return `Reminder ${formatSnoozeTime(remindAt, sentAt)}${reminderTrigger === 'no_reply' ? ' if no reply' : ''}.`
    } catch (err) {
      // The caller's "Sent." toast carries this.
      return `The reminder could not be set: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  sendRef.current = () => { void sendInGmail() }
  scheduleRef.current = () => { if (!sending) setScheduleOpen(true) }

  // The draft is saved to the mailbox first (nothing is lost whatever this
  // machine does next), then queued in core to send at `sendAt`.
  const scheduleInGmail = async (sendAt: Date) => {
    setScheduleOpen(false)
    if (!editor || sending) return
    const text = editor.getText().trim()
    if (!text) { toast.error(isNew ? 'Message is empty.' : 'Draft is empty.'); return }
    if (toList.length === 0) { toast.error('Add at least one recipient.'); return }
    // A reminder counts from when the message actually goes.
    const reminderAfterMs = reminder ? reminderTime(reminder, sendAt).getTime() - sendAt.getTime() : 0
    if (reminder && reminderAfterMs <= 0) { toast.error('The reminder is before the send time. Pick a later one.'); return }
    sentRef.current = true
    if (autosaveTimer.current) window.clearTimeout(autosaveTimer.current)
    setSending(true)
    await waitForSaveIdle()
    try {
      const draft = buildDraftPayload()
      if (!draft) throw new Error('Draft is empty.')
      const saved = await window.ipc.invoke('gmail:saveDraft', { ...draft, draftId: draftIdRef.current })
      if (saved.error || !saved.draftId) throw new Error(saved.error ?? 'Could not save the draft.')
      draftIdRef.current = saved.draftId
      const result = await window.ipc.invoke('gmail:scheduleSend', {
        payload: {
          threadId: draft.threadId,
          to: toList.join(', '),
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject || '(No subject)',
          bodyHtml: draft.bodyHtml,
          bodyText: draft.bodyText,
          inReplyTo: draft.inReplyTo,
          references: draft.references,
          attachments: draft.attachments,
        },
        sendAt: sendAt.toISOString(),
        draftId: saved.draftId,
        reminder: reminder ? { afterMs: Math.round(reminderAfterMs), trigger: reminderTrigger } : undefined,
      })
      if (!result.ok || !result.id) throw new Error(result.error ?? 'Could not schedule it.')
      analytics.emailScheduled()
      if (reminder) analytics.emailReminderSet('scheduled')
      const id = result.id
      toast(`Scheduled for ${formatSnoozeTime(sendAt, new Date())}`, {
        description: reminder
          ? `It waits in Drafts until then. Reminder ${formatSnoozeTime(reminderTime(reminder, sendAt), new Date())}${reminderTrigger === 'no_reply' ? ' if no reply' : ''}.`
          : 'It waits in Drafts until then.',
        action: {
          label: 'Cancel',
          onClick: () => {
            void window.ipc.invoke('gmail:cancelScheduled', { id }).then(() => toast('Schedule cancelled. The message is in Drafts.'))
          },
        },
      })
      closedRef.current = true
      onClose()
    } catch (err) {
      sentRef.current = false
      toast.error(`Could not schedule: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSending(false)
    }
  }
  // The modal composer closes through Radix's own Escape; the inline one here.
  escapeRef.current = () => {
    if (isModal) return false
    if (linkOpen) cancelLink()
    else handleClose()
    return true
  }

  const insertSnippet = (snippet: blocks.EmailSnippet) => {
    setSnippetsOpen(false)
    if (!editor) return
    const text = expandSnippet(snippet.body, { firstName: firstNameOf(toList[0]) })
    editor.chain().focus().insertContent(snippetHtml(text)).run()
    analytics.emailSnippetInserted()
  }
  const closeSnippets = (open: boolean) => {
    if (open) return
    setSnippetsOpen(false)
    if (!editor) return
    if (snippetTriggerRef.current === 'semicolon') editor.chain().focus().insertContent(';').run()
    else editor.commands.focus()
  }

  // Composer-level shortcuts, on the wrapper so they work from any field.
  // Inner handlers (recipient menu, link bar, AI Enter) preventDefault first
  // and keep priority via the defaultPrevented check.
  const onComposerKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      // Deferred one tick: a recipient field may have just committed a
      // half-typed address, and send must read the re-rendered list.
      window.setTimeout(() => sendRef.current(), 0)
      return
    }
    if (mod && e.shiftKey && e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      scheduleRef.current()
      return
    }
    if (mod && !e.shiftKey && e.key === ';') {
      e.preventDefault()
      e.stopPropagation()
      openSnippets('other')
      return
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'r') {
      e.preventDefault()
      e.stopPropagation()
      if (!sending) setReminderOpen(true)
      return
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      e.stopPropagation()
      setShowCc(true)
      setCcFocusSignal((n) => n + 1)
      return
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault()
      e.stopPropagation()
      setShowBcc(true)
      setBccFocusSignal((n) => n + 1)
      return
    }
    // The modal variant closes via Radix's own Escape handling.
    if (!isModal && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (linkOpen) cancelLink()
      else handleClose()
    }
  }

  const refineWithCopilot = () => {
    if (!editor || !thread) return
    const currentDraft = editor.getText().trim()
    const threadSubject = thread.subject || '(No subject)'

    const lines: string[] = []
    lines.push(`Help me refine this draft email response. **Please ask me how I want to refine it before making any changes** — wait for my answer, then apply the edits.`)
    lines.push('')
    lines.push(`**Mode:** ${modeLabel}`)
    lines.push(`**Subject:** ${threadSubject}`)
    lines.push('')
    lines.push(`## Thread (${thread.messages.length} message${thread.messages.length === 1 ? '' : 's'})`)
    lines.push('')
    thread.messages.forEach((message, index) => {
      lines.push(`### Message ${index + 1}`)
      if (message.from) lines.push(`**From:** ${message.from}`)
      if (message.to) lines.push(`**To:** ${message.to}`)
      if (message.date) lines.push(`**Date:** ${message.date}`)
      lines.push('')
      lines.push((message.body || '(empty)').trim())
      lines.push('')
    })

    lines.push(`## Current draft`)
    lines.push('')
    lines.push(currentDraft || '(empty — no draft yet)')

    window.__pendingEmailDraft = { prompt: lines.join('\n') }
    window.dispatchEvent(new Event('email-block:draft-with-assistant'))
  }

  const inner = (
    <>
      <RecipientField
        label="To"
        value={toList}
        onChange={setToList}
        autoFocus={isNew || mode === 'forward'}
        trailing={
          <div className="flex gap-2.5">
            {!showCc && (
              <TextButton className="text-sm"
                variant="muted"
                onClick={() => setShowCc(true)}
              >Cc</TextButton>
            )}
            {!showBcc && (
              <TextButton className="text-sm"
                variant="muted"
                onClick={() => setShowBcc(true)}
              >Bcc</TextButton>
            )}
          </div>
        }
      />
      {showCc && <RecipientField label="Cc" value={ccList} onChange={setCcList} focusSignal={ccFocusSignal} />}
      {showBcc && <RecipientField label="Bcc" value={bccList} onChange={setBccList} focusSignal={bccFocusSignal} />}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Input
          size="md"
          value={aiPrompt}
          onChange={(event) => setAiPrompt(event.target.value)}
          placeholder={hasGenerated
            ? 'Edit the draft (e.g. add a line about…, remove the last paragraph)…'
            : isNew
              ? 'Describe the email and let AI write it…'
              : 'Describe your reply and let AI write it…'}
          disabled={generating}
          onKeyDown={(event) => {
            // Plain Enter runs the AI writer; Cmd/Ctrl+Enter bubbles to send.
            if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
              event.preventDefault()
              void runAiBar()
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          onClick={() => { void runAiBar() }}
          disabled={generating}
          tooltip={hasGenerated ? 'Apply this edit to the draft' : 'Write a draft with AI'}
        >
          {generating ? <Spinner size="md" /> : <Sparkles className="size-4" />}
          {generating
            ? (hasGenerated ? 'Editing…' : 'Writing…')
            : (hasGenerated ? 'Edit' : 'Write')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-x-1.5 gap-y-2 border-b border-border px-3 pb-2.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => { void runAi('Improve the clarity, grammar, and flow of this email while preserving its meaning.', 'rewrite') }}
          disabled={generating}
        >Improve</Button>
        {TONE_PRESETS.map((preset) => (
          <Button
            key={preset.key}
            type="button"
            variant="outline"
            size="xs"
            onClick={() => { void runAi(preset.instruction, 'rewrite') }}
            disabled={generating}
          >{preset.label}</Button>
        ))}
      </div>
      {(isModal || mode === 'forward') && (
        <div className="flex min-h-8 items-center gap-2 border-b border-border px-3 text-base">
          <span className="text-muted-foreground">Subject</span>
          <Input
            variant="bare"
            className="min-w-0 flex-1 text-base"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
          />
        </div>
      )}
      <EditorContent
        editor={editor}
        className={cn('w-full overflow-y-auto', isModal ? 'min-h-0 flex-1' : 'max-h-[360px]')}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          void addFiles(event.target.value ? event.currentTarget.files : null)
          event.currentTarget.value = ''
        }}
      />
      {attachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2">
          {attachments.map((att) => (
            <Card
              key={att.id}
              variant="soft"
              size="none"
              className="inline-flex max-w-60 items-center gap-1.5 px-2 py-1 text-sm text-foreground"
              title={att.filename}
            >
              <Paperclip className="size-3 shrink-0" />
              <span className="truncate">{att.filename}</span>
              <span className="shrink-0 text-muted-foreground">{formatAttachmentSize(att.size)}</span>
              <IconButton
                size="xs"
                onClick={() => removeAttachment(att.id)}
                label={`Remove ${att.filename}`}
              ><X /></IconButton>
            </Card>
          ))}
          <span className="text-sm text-muted-foreground tabular-nums">
            {composerTotalLabel(attachments.map((a) => a.size))}
          </span>
        </div>
      )}
      {linkOpen && (
        <div
          className="flex items-center gap-1.5 border-t border-border bg-muted/30 px-3 py-2"
          onMouseDown={(event) => event.preventDefault()}
        >
          <Input
            ref={linkInputRef}
            size="sm"
            className="flex-1"
            value={linkUrl}
            onChange={(event) => setLinkUrl(event.target.value)}
            placeholder="https://example.com"
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                applyLink()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancelLink()
              }
            }}
          />
          <Button type="button" size="xs" onClick={applyLink}>Apply</Button>
          <Button type="button" variant="outline" size="xs" onClick={cancelLink}>Cancel</Button>
        </div>
      )}
      {/* flex-wrap: every button here is shrink-0, so on a narrow pane the
          formatting toolbar wraps to its own line instead of overflowing
          into (and clipping) the Discard button. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => { void sendInGmail() }}
            disabled={sending}
            tooltip={isNew ? 'Send this email' : 'Send this reply'}
          >
            {sending ? <Spinner size="md" /> : <Send className="size-4" />}
            {sending ? 'Sending…' : 'Send'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => scheduleRef.current()}
            disabled={sending}
            tooltip={`Send later (${isMac ? '⌘⇧↵' : 'Ctrl+Shift+Enter'})`}
          >
            <Clock className="size-4" />
            Schedule
          </Button>
          <SnoozePicker
            open={scheduleOpen}
            onOpenChange={(open) => { if (!open) { setScheduleOpen(false); editor?.commands.focus() } }}
            title="Send later…"
            optionsFor={scheduleOptions}
            submitLabel="Schedule"
            onPick={(when) => { void scheduleInGmail(when) }}
          />
          <Button
            type="button"
            variant={reminder ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setReminderOpen(true)}
            disabled={sending}
            aria-pressed={reminder !== null}
            tooltip={`Remind me if no reply (${isMac ? '⌘⇧R' : 'Ctrl+Shift+R'})`}
          >
            <Bell className="size-4" />
            {reminderChipLabel(reminder, new Date())}
          </Button>
          {reminder && (
            <IconButton size="xs" label="No reminder" tooltip="No reminder" onClick={() => setReminder(null)} disabled={sending}>
              <X />
            </IconButton>
          )}
          <SnoozePicker
            open={reminderOpen}
            onOpenChange={(open) => { if (!open) { setReminderOpen(false); editor?.commands.focus() } }}
            title="Remind me…"
            optionsFor={reminderOptions}
            submitLabel="Remind"
            onPick={(when) => { setReminder(choiceFromPick(when, new Date())); setReminderOpen(false); editor?.commands.focus() }}
          >
            <ReminderTriggerToggle trigger={reminderTrigger} onChange={setReminderTrigger} />
          </SnoozePicker>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={sending}
            tooltip="Attach files"
          >
            <Paperclip className="size-4" />
            Attach
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openSnippets('other')}
            disabled={sending}
            tooltip={`Insert a snippet (; or ${isMac ? '⌘' : 'Ctrl'}+;)`}
          >
            <FileText className="size-4" />
            Snippets
          </Button>
          <SnippetPalette open={snippetsOpen} onOpenChange={closeSnippets} onInsert={insertSnippet} />
          {thread && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={refineWithCopilot}
              tooltip="Refine this draft with Copilot"
            >
              <Sparkles className="size-4" />
              Refine
            </Button>
          )}
        </div>
        {/* Toolbar + Discard share one wrap unit so Discard never strands on
            a line of its own: wide panes show a single row (unit grows, so
            ml-auto pins Discard to the right edge); narrow panes wrap the
            whole unit to a second full-width row with the same alignment.
            flex-auto (content basis) is what makes the unit wrap at all —
            a flex-1 zero basis would "fit" forever and squeeze instead. */}
        <div className="flex flex-auto flex-wrap items-center gap-x-3 gap-y-2">
          {editor && <ComposeToolbar editor={editor} onOpenLink={openLink} />}
          <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={handleDiscard}>
            Discard
          </Button>
        </div>
      </div>
    </>
  )

  if (isModal) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) handleClose() }}>
        <DialogContent size="3xl"
          showCloseButton={false}
          aria-describedby={undefined}
          className="flex h-[min(720px,calc(100vh-4rem))] flex-col gap-0 overflow-hidden p-0 font-sans"
          onKeyDown={onComposerKeyDown}
          {...dropProps}
          onEscapeKeyDown={(event) => {
            // Radix's Escape runs document-capture, before the inner fields
            // can claim it — let the link bar and an open recipient-suggestion
            // menu win; only a bare Escape closes the whole composer.
            if (linkOpen) {
              event.preventDefault()
              cancelLink()
              return
            }
            const target = event.target as HTMLElement | null
            if (target?.closest('[data-suggestions-open]')) event.preventDefault()
          }}
        >
          {/* Exception (kit/page): the compose window's own title row, a dialog's, not a pane's. */}
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
            <DialogTitle className="flex-1 text-base font-medium text-foreground">{modeLabel}</DialogTitle>
            <IconButton
              type="button"
              onClick={handleClose}
              label="Close compose"
            >
              <X />
            </IconButton>
          </div>
          {inner}
          {dropOverlay}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <div
      className="gmail-compose-inline relative ml-10 max-w-[720px] overflow-hidden rounded-lg border border-border bg-background font-sans"
      onKeyDown={onComposerKeyDown}
      {...dropProps}
    >
      {dropOverlay}
      <div className="flex h-8 items-center justify-between border-b border-border px-3">
        <span className="text-sm font-medium text-muted-foreground">{modeLabel}</span>
        <IconButton
          type="button"
          size="sm"
          onClick={handleClose}
          label="Close compose"
        >
          <X />
        </IconButton>
      </div>
      {inner}
    </div>
  )
})

// Over a thread with a reminder (2026-12-19): a due one says nobody has
// replied and offers the three ways on, Superhuman's follow up, remind
// again and dismiss; a waiting one says when it comes back.
function ReminderBanner({ thread, onFollowUp, onEdit, onDismiss }: {
  thread: GmailThread
  onFollowUp: () => void
  onEdit: () => void
  onDismiss: () => void
}) {
  const now = new Date()
  const due = Boolean(thread.reminderDueAt)
  const lastDate = latestMessage(thread)?.date || thread.date
  return (
    <div className={cn('gmail-reminder-banner', due && 'gmail-reminder-banner-due')} role="status">
      {due ? <BellRing className="size-4 shrink-0" /> : <Bell className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1 truncate">
        {due
          ? `No reply${lastDate ? ` since ${formatInboxTime(lastDate)}` : ''}. Time to follow up?`
          : `Reminder set for ${formatSnoozeTime(new Date(thread.reminderAt!), now)}`}
      </span>
      {due && <Button type="button" size="xs" onClick={onFollowUp}><Reply className="size-3.5" />Follow up</Button>}
      <Button type="button" variant="outline" size="xs" onClick={onEdit}>{due ? 'Remind again' : 'Change'}</Button>
      <Button type="button" variant="ghost" size="xs" onClick={onDismiss}>
        <BellOff className="size-3.5" />{due ? 'Dismiss' : 'Remove'}
      </Button>
    </div>
  )
}

export function ThreadDetail({
  thread,
  onClose,
  hidden,
  keysDisabled,
  onComposingChange,
  onSetCategory,
  labels = BUILTIN_LABELS,
  onOpenNote,
  onReminder,
  muted,
  onUnsubscribe,
  onToggleMute,
}: {
  thread: GmailThread
  onClose: () => void
  hidden?: boolean
  /** Follow-up reminders: edit (the picker) or dismiss the thread's reminder. */
  onReminder?: (thread: GmailThread, action: 'edit' | 'dismiss') => void
  /** True while a dialog is open above the inbox; suspends the reply keys. */
  keysDisabled?: boolean
  /** Reports whether the inline composer is open, so list shortcuts pause. */
  onComposingChange?: (composing: boolean) => void
  /** Present for inbox threads only — search results aren't in the cache the correction writes to. */
  onSetCategory?: (threadId: string, category: EmailCategory) => Promise<void>
  /** The label registry (built-ins + user-defined) for the chip and correction dropdown. */
  labels?: EmailLabelInfo[]
  /** Opens a knowledge note (workspace-relative path); enables the people strip. */
  onOpenNote?: (path: string) => void
  /** Muted (2026-12-20): a banner says so, with Unmute. */
  muted?: boolean
  /** Shift+U's button, shown when the thread carries List-Unsubscribe. */
  onUnsubscribe?: () => void
  onToggleMute?: () => void
}) {
  const [composeMode, setComposeMode] = useState<ComposeMode | null>(null)
  const [selfEmail, setSelfEmail] = useState<string>('')
  // null until gmail:getAccountEmail settles — the people lookup waits so the
  // user's own note never flashes in as a chip.
  const [selfEmailLoaded, setSelfEmailLoaded] = useState(false)
  const [peopleNotes, setPeopleNotes] = useState<ThreadPersonNote[]>([])
  // Unread messages open with the latest; older read ones fold to a header.
  const [expandedIndices, setExpandedIndices] = useState<Set<number>>(() => initialExpanded(thread.messages))
  // A message that syncs in while the detail is mounted (kept open, or warmed
  // by prefetch before it was ever shown) opens like it would on a fresh
  // mount (2026-12-20), so a warmed thread never shows its newest folded.
  const seenMessageCountRef = useRef(thread.messages.length)
  useEffect(() => {
    const seen = seenMessageCountRef.current
    seenMessageCountRef.current = thread.messages.length
    if (thread.messages.length <= seen) return
    const arrived = initialExpanded(thread.messages.slice(seen))
    setExpandedIndices((current) => {
      const next = new Set(current)
      for (const i of arrived) next.add(seen + i)
      return next
    })
  }, [thread.messages])
  // The n / p cursor. Null until the reader first presses one of them, so
  // o / Enter keep closing the thread for someone who never does.
  const [focusedMessage, setFocusedMessage] = useState<number | null>(null)
  const [quotesShown, setQuotesShown] = useState<Set<number>>(() => new Set())
  const messageRefs = useRef<Array<HTMLDivElement | null>>([])
  // Every file in the thread, in order, and the one the preview shows (null: closed).
  const attachmentList = useMemo(() => threadAttachments(thread.messages), [thread.messages])
  const hasUnsubscribe = useMemo(() => threadUnsubscribeTarget(thread.messages) !== null, [thread.messages])
  // Replies queued in the outbox show under the thread's messages, as sent.
  const outbox = useOutbox()
  const queuedHere = useMemo(() => outboxForThread(outbox?.items ?? [], thread.threadId), [outbox?.items, thread.threadId])
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const previewOpen = previewIndex !== null

  // The connected Gmail address, so reply-all can exclude "me".
  useEffect(() => {
    let cancelled = false
    window.ipc.invoke('gmail:getAccountEmail', {})
      .then((res) => { if (!cancelled && res?.email) setSelfEmail(res.email) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setSelfEmailLoaded(true) })
    return () => { cancelled = true }
  }, [])

  // Match everyone on the thread against the knowledge base (same deterministic
  // email-then-name resolver the meeting prep card uses) so people with a note
  // are one click away from it. Keyed on the participant signature, not the
  // thread object — sync ticks swap thread identity without changing who's on it.
  const participants = useMemo(() => collectThreadParticipants(thread, selfEmail), [thread, selfEmail])
  const participantsKey = useMemo(
    () => participants.map((p) => (p.self ? '!' : '') + p.email).join(','),
    [participants],
  )
  const participantsRef = useRef(participants)
  participantsRef.current = participants
  useEffect(() => {
    if (!onOpenNote || !selfEmailLoaded) return
    const attendees = participantsRef.current
    if (attendees.length === 0) {
      setPeopleNotes([])
      return
    }
    let cancelled = false
    window.ipc.invoke('meeting-prep:resolve', { attendees })
      .then((res) => {
        if (cancelled) return
        setPeopleNotes(res.attendees
          .filter((a) => a.note != null)
          .map((a) => ({
            label: a.note!.name || a.label,
            path: a.note!.path,
            role: a.note!.role,
            organization: a.note!.organization,
          })))
      })
      .catch(() => { if (!cancelled) setPeopleNotes([]) })
    return () => { cancelled = true }
  }, [participantsKey, selfEmailLoaded, onOpenNote])

  const replyAllRecipients = useMemo(
    () => buildRecipients('replyAll', thread, selfEmail),
    [thread, selfEmail],
  )
  const canReplyAll = replyAllRecipients.cc.length > 0 || replyAllRecipients.to.length > 1
  const replyAllButton = canReplyAll ? (
    <Button variant="outline" size="sm" onClick={() => setComposeMode('replyAll')}>
      <ReplyAll size={16} />
      Reply All
    </Button>
  ) : null

  const toggleExpand = useCallback((index: number) => {
    setExpandedIndices((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }, [])

  const toggleQuotes = useCallback((index: number) => {
    setQuotesShown((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }, [])

  // n / p glide the cursor's message into view. Only on a cursor move, so
  // folding the message under it doesn't jerk the thread around.
  useEffect(() => {
    if (focusedMessage === null) return
    messageRefs.current[focusedMessage]?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [focusedMessage])

  // The reading keys (lib/email-reading). Capture phase, so they're seen
  // before EmailView's list keys, which give o / Enter to the thread itself.
  const messageCount = thread.messages.length
  useEffect(() => {
    if (hidden || keysDisabled || composeMode !== null || previewOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || isEditableTarget(e.target)) return
      const attachmentAction = attachmentActionFor(e, isMac)
      if (attachmentAction) {
        if (attachmentList.length === 0) return
        e.preventDefault()
        e.stopPropagation()
        if (attachmentAction === 'preview') setPreviewIndex(previewStart(attachmentList, focusedMessage))
        else void saveAllAttachments(attachmentList.map((a) => a.attachment))
        return
      }
      const action = readingActionFor(e, isMac, focusedMessage !== null)
      if (!action) return
      // Enter on a focused button or link is that control's own click.
      if (e.key === 'Enter' && e.target instanceof Element && e.target.closest('button, a, [role="button"]')) return
      e.preventDefault()
      e.stopPropagation()
      switch (action.kind) {
        case 'step':
          // A header clicked earlier keeps DOM focus, and Enter would click it
          // rather than fold the message the cursor moved to.
          if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.gmail-message-stack')) {
            document.activeElement.blur()
          }
          setFocusedMessage((current) => stepMessage(current, action.delta, messageCount))
          return
        case 'toggle-focused':
          if (focusedMessage !== null) toggleExpand(focusedMessage)
          return
        case 'expand-all':
          setExpandedIndices(new Set(thread.messages.map((_, i) => i)))
          return
        case 'collapse-all':
          setExpandedIndices(new Set())
          return
        case 'toggle-quotes': {
          const target = quoteTarget(focusedMessage, messageCount)
          if (target === null) return
          // Quotes live in the body, so a folded message unfolds to show them.
          if (!expandedIndices.has(target)) {
            setExpandedIndices((prev) => new Set(prev).add(target))
            setQuotesShown((prev) => new Set(prev).add(target))
          } else {
            toggleQuotes(target)
          }
          return
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [hidden, keysDisabled, composeMode, previewOpen, attachmentList, focusedMessage, messageCount, expandedIndices, thread.messages, toggleExpand, toggleQuotes])

  // Let EmailView pause its list shortcuts while our composer is open. The
  // cleanup resets on hide/unmount so a hidden-but-mounted detail (up to 5 are
  // kept alive) can't block them.
  useEffect(() => {
    if (hidden) return
    // The attachment preview pauses them too: it is a modal over the reader.
    onComposingChange?.(composeMode !== null || previewOpen)
    return () => onComposingChange?.(false)
  }, [hidden, composeMode, previewOpen, onComposingChange])

  // Superhuman-style reply keys for the visible thread. Scoped by `hidden` so
  // only the on-screen ThreadDetail listens. Escape closes the inline composer
  // first; with none open it falls through to EmailView's close-thread.
  useEffect(() => {
    if (hidden || keysDisabled || previewOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (e.key === 'Escape') {
        if (composeMode !== null) {
          e.preventDefault()
          setComposeMode(null)
        }
        return
      }
      if (composeMode !== null || isEditableTarget(e.target)) return
      if (e.key === 'r') {
        e.preventDefault()
        setComposeMode('reply')
      } else if (e.key === 'a') {
        e.preventDefault()
        setComposeMode(canReplyAll ? 'replyAll' : 'reply')
      } else if (e.key === 'f') {
        e.preventDefault()
        setComposeMode('forward')
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [hidden, keysDisabled, previewOpen, composeMode, canReplyAll])

  return (
    <div className={cn('gmail-detail gmail-detail-inline', hidden && 'gmail-detail-hidden')}>
      <div className="gmail-detail-toolbar">
        <div className="gmail-thread-subject-inline">{thread.subject || '(No subject)'}</div>
        {onSetCategory && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="xs"
                pill
                tooltip="Correct the category — the classifier learns from this"
              >
                {thread.category ? labelNameFor(labels, thread.category) : 'Categorize'}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="font-sans">
              {labels.map((l) => (
                <DropdownMenuItem
                  key={l.id}
                  onSelect={() => { void onSetCategory(thread.threadId, l.id) }}
                  className={cn(l.id === thread.category && 'font-semibold')}
                >
                  {l.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <IconButton size="lg" onClick={onClose} label="Close thread">
          <span>×</span>
        </IconButton>
      </div>

      <div className="gmail-thread-body">
        {muted && onToggleMute && (
          <div className="gmail-reminder-banner" role="status">
            <BellOff className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">This conversation is muted. New replies skip the inbox.</span>
            <Button type="button" variant="outline" size="xs" onClick={onToggleMute} tooltip="Shift+M">Unmute</Button>
          </div>
        )}
        {!muted && onUnsubscribe && hasUnsubscribe && (
          <div className="gmail-reminder-banner" role="note">
            <MailX className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">From a mailing list.</span>
            <Button type="button" variant="outline" size="xs" onClick={onUnsubscribe} tooltip="Shift+U">Unsubscribe</Button>
          </div>
        )}
        {onReminder && (thread.reminderDueAt || thread.reminderAt) && (
          <ReminderBanner
            thread={thread}
            onFollowUp={() => setComposeMode('reply')}
            onEdit={() => onReminder(thread, 'edit')}
            onDismiss={() => onReminder(thread, 'dismiss')}
          />
        )}
        {thread.summary && (
          <div className="gmail-thread-summary">
            <span className="gmail-thread-summary-label">Summary</span>
            <span className="gmail-thread-summary-text">{thread.summary}</span>
          </div>
        )}
        {peopleNotes.length > 0 && onOpenNote && (
          <div className="gmail-thread-people">
            {peopleNotes.map((person) => (
              <Button
                key={person.path}
                variant="outline"
                size="xs"
                pill
                tooltip={[person.role, person.organization].filter(Boolean).join(' · ') || 'Open note'}
                onClick={() => onOpenNote(person.path)}
              >
                <BookUser size={13} />
                {person.label}
              </Button>
            ))}
          </div>
        )}
        <div className="gmail-message-stack">
          {thread.messages.map((message, index) => {
            const isExpanded = expandedIndices.has(index)
            return (
              <div
                key={message.id || index}
                ref={(el) => { messageRefs.current[index] = el }}
                className={cn('gmail-message', isExpanded && 'gmail-message-expanded', focusedMessage === index && 'gmail-message-focused')}
                data-message-index={index}
              >
                <div className="gmail-message-avatar" style={{ backgroundColor: avatarColor(message.from) }}>
                  {getInitial(message.from)}
                </div>
                <div className="gmail-message-main">
                  <RowButton
                    className="block"
                    onClick={() => { setFocusedMessage(index); toggleExpand(index) }}
                    aria-expanded={isExpanded}
                  >
                    <div className="gmail-message-meta">
                      <div className="gmail-message-from">
                        <strong>{extractName(message.from)}</strong>
                        {isExpanded && <span>{extractAddress(message.from)}</span>}
                      </div>
                      <div className="gmail-message-date">
                        {isExpanded ? formatFullDate(message.date) : formatInboxTime(message.date)}
                      </div>
                    </div>
                    {isExpanded ? (
                      <>
                        <div className="gmail-message-to">to {message.to || 'me'}</div>
                        {message.cc && <div className="gmail-message-cc">cc {message.cc}</div>}
                      </>
                    ) : (
                      <div className="gmail-message-snippet">
                        {(message.attachments?.length ?? 0) > 0 && (
                          <span className="gmail-message-snippet-clip" aria-label={`${message.attachments!.length} attachments`}>
                            <Paperclip size={12} />{message.attachments!.length > 1 && message.attachments!.length}
                          </span>
                        )}
                        {snippet(message.body)}
                      </div>
                    )}
                  </RowButton>
                  {isExpanded && (
                    <MessageBody
                      message={message}
                      threadId={thread.threadId}
                      showQuotes={quotesShown.has(index)}
                      onToggleQuotes={() => toggleQuotes(index)}
                    />
                  )}
                  {isExpanded && message.attachments && message.attachments.length > 0 && (
                    <MessageAttachments
                      attachments={message.attachments}
                      onPreview={(att) => {
                        const at = attachmentList.findIndex((a) => a.attachment.savedPath === att.savedPath)
                        setPreviewIndex(at >= 0 ? at : 0)
                      }}
                    />
                  )}
                </div>
              </div>
            )
          })}
          {queuedHere.map((item) => <OutboxMessageCard key={item.queueId} item={item} />)}
        </div>

        <AttachmentPreviewDialog
          items={attachmentList}
          index={hidden ? null : previewIndex}
          onIndexChange={setPreviewIndex}
          onClose={() => setPreviewIndex(null)}
        />

        <div className="gmail-thread-actions">
          {replyAllButton}
          <Button variant="outline" size="sm" onClick={() => setComposeMode('reply')}>
            <Reply size={16} />
            Reply
          </Button>
          <Button variant="outline" size="sm" onClick={() => setComposeMode('forward')}>
            <Forward size={16} />
            Forward
          </Button>
        </div>

        {composeMode && (
          <ComposeBox
            key={composeMode}
            mode={composeMode}
            thread={thread}
            selfEmail={selfEmail}
            onClose={() => setComposeMode(null)}
          />
        )}
      </div>
    </div>
  )
}

// One inbox/search row (plus its kept-alive ThreadDetail). Memoized so cursor
// moves and page appends only re-render the rows whose props actually changed
// — re-rendering the whole list mid-scroll is what janks the frame.
const ThreadRow = memo(function ThreadRow({
  thread,
  isSelected,
  isFocused,
  isPicked,
  onPick,
  isMounted,
  isLeaving,
  keysDisabled,
  section,
  chip,
  chipWaiting,
  isVip,
  vipSenderOn,
  vipDomain,
  vipDomainOn,
  onToggleVip,
  onMoveToSplit,
  onSetCategory,
  labels,
  onToggle,
  onMarkRead,
  onArchive,
  onTrash,
  onSnooze,
  onSetImportance,
  onHoverIn,
  onHoverOut,
  onCloseThread,
  onComposingChange,
  onOpenNote,
  onReminder,
  muted,
  onUnsubscribe,
  onToggleMute,
}: {
  thread: GmailThread
  isSelected: boolean
  isFocused: boolean
  /** In the multi-select pick (lib/email-selection): a check in the dot's place and a tint. */
  isPicked: boolean
  /** Shift+click picks a range, Mod+click toggles the row; a plain click opens it. */
  onPick: (thread: GmailThread, mode: 'toggle' | 'range') => void
  isMounted: boolean
  isLeaving: boolean
  keysDisabled: boolean
  /** Which inbox section the row is rendered in; null hides the importance toggle (e.g. search results). */
  section: 'important' | 'other' | null
  /** Status pill after the subject — "Reply ready" or waiting age ("Waiting 3d"). The category chip renders automatically from thread.category. */
  chip?: string | null
  chipWaiting?: boolean
  /** From a VIP sender (lib/email-views): a VIP chip, and the menu says remove. */
  isVip: boolean
  /** The sender's own address is a VIP entry (the menu label flips). */
  vipSenderOn: boolean
  /** The sender's domain, or '' for a shared one (gmail.com) the menu leaves out. */
  vipDomain: string
  vipDomainOn: boolean
  onToggleVip: (threadId: string, scope: 'sender' | 'domain') => void
  /** m: move the sender to a split (2026-12-19). */
  onMoveToSplit: (threadId: string) => void
  onSetCategory?: (threadId: string, category: EmailCategory) => Promise<void>
  /** Label registry — stable reference from EmailView state (this row is memoized). */
  labels: EmailLabelInfo[]
  onToggle: (thread: GmailThread) => void
  onMarkRead: (threadId: string, read?: boolean) => Promise<void>
  onArchive: (threadId: string) => Promise<void>
  onTrash: (threadId: string) => Promise<void>
  onSnooze?: (threadId: string) => void
  onSetImportance: (threadId: string, importance: 'important' | 'other') => Promise<void>
  onHoverIn: (thread: GmailThread) => void
  onHoverOut: () => void
  onCloseThread: () => void
  onComposingChange: (composing: boolean) => void
  /** Opens a knowledge note — forwarded to ThreadDetail's people strip. */
  onOpenNote?: (path: string) => void
  /** Follow-up reminders, forwarded to ThreadDetail's banner. */
  onReminder?: (thread: GmailThread, action: 'edit' | 'dismiss') => void
  /** Unsubscribe and mute (2026-12-20), forwarded to ThreadDetail's banners. */
  muted?: boolean
  onUnsubscribe?: (thread: GmailThread) => void
  onToggleMute?: (threadId: string) => void
}) {
  const latest = latestMessage(thread)
  const isUnread = thread.unread === true
  const attachmentHint = useMemo(() => rowAttachmentLabel(threadAttachments(thread.messages)), [thread.messages])
  // Category chip on classified rows so the list itself answers "worth
  // opening?". Plain correspondence gets none — with granular labels
  // (Investor, Customer, …) available, "Direct" is the default case and
  // absence reads cleaner than a chip stating it. It stays available in the
  // correction dropdown and the Everything-else filter pills.
  const categoryChip = thread.category && thread.category !== 'correspondence'
    ? labelNameFor(labels, thread.category)
    : null
  const stop = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation()
  }
  return (
    <div className={cn('gmail-row-group', !isMounted && 'gmail-row-group-cv', isLeaving && 'gmail-row-group-leaving')}>
      <EmailThreadContextMenu
        threadId={thread.threadId}
        unread={isUnread}
        category={thread.category}
        section={section}
        labels={labels}
        vipSenderOn={vipSenderOn}
        vipDomain={vipDomain}
        vipDomainOn={vipDomainOn}
        onToggleVip={onToggleVip}
        onMoveToSplit={onMoveToSplit}
        onMarkRead={onMarkRead}
        onSetImportance={onSetImportance}
        onSetCategory={onSetCategory}
        onArchive={onArchive}
        onTrash={onTrash}
        onSnooze={onSnooze}
      >
        <div
          className={cn('gmail-row-shell', isSelected && 'gmail-row-shell-selected')}
          data-thread-id={thread.threadId}
          onMouseEnter={() => onHoverIn(thread)}
          onMouseLeave={onHoverOut}
        >
          {/* Exception (kit/button): the inbox row, whose grid, unread dot, open-thread bar and j/k cursor ring are one design in App.css (.gmail-row). */}
          <Pressable
            className={cn('gmail-row', isSelected && 'gmail-row-selected', isUnread && 'gmail-row-unread', isFocused && 'gmail-row-focused', isPicked && 'gmail-row-picked')}
            data-picked={isPicked ? '' : undefined}
            // Shift+click would otherwise also select the text between rows.
            onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }}
            onClick={(e) => {
              if (e.shiftKey) onPick(thread, 'range')
              else if (isMac ? e.metaKey : e.ctrlKey) onPick(thread, 'toggle')
              else onToggle(thread)
            }}
          >
            {isPicked
              ? <Check size={12} strokeWidth={3} className="gmail-row-check" aria-label="Selected" />
              : <span className="gmail-row-dot" aria-hidden />}
            <span className="gmail-row-sender">{extractName(latest?.from || thread.from)}</span>
            <span className="gmail-row-content">
              <strong>{thread.summary || thread.subject || '(No subject)'}</strong>
              <span>{thread.summary ? thread.subject : snippet(thread.preview || latest?.body || thread.latest_email)}</span>
              {attachmentHint && (
                <span className="gmail-row-chip gmail-row-chip-attachment" title={attachmentHint}>
                  <Paperclip size={11} aria-hidden /><span className="truncate">{attachmentHint}</span>
                </span>
              )}
              {isVip && <span className="gmail-row-chip gmail-row-chip-vip">VIP</span>}
              {categoryChip && <span className="gmail-row-chip">{categoryChip}</span>}
              {chip && <span className={cn('gmail-row-chip', chipWaiting ? 'gmail-row-chip-waiting' : 'gmail-row-chip-ready')}>{chip}</span>}
            </span>
            <span className="gmail-row-date">{formatInboxTime(latest?.date || thread.date)}</span>
          </Pressable>
          <div className="gmail-row-actions" onMouseDown={stop} onClick={stop}>
            {section && (
              <IconButton
                tooltip={section === 'important' ? 'Not important — teach the classifier' : 'Important — teach the classifier'}
                label={section === 'important' ? 'Mark as not important' : 'Mark as important'}
                onClick={(e) => { stop(e); void onSetImportance(thread.threadId, section === 'important' ? 'other' : 'important') }}
              >
                {section === 'important' ? <StarOff size={15} /> : <Star size={15} />}
              </IconButton>
            )}
            <IconButton
              tooltip={isUnread ? 'Mark as read' : 'Mark as unread'}
              label={isUnread ? 'Mark as read' : 'Mark as unread'}
              onClick={(e) => { stop(e); void onMarkRead(thread.threadId, isUnread) }}
            >
              {isUnread ? <CheckCheck size={15} /> : <Mail size={15} />}
            </IconButton>
            <IconButton
              tooltip="Archive"
              label="Archive"
              onClick={(e) => { stop(e); void onArchive(thread.threadId) }}
            >
              <Archive size={15} />
            </IconButton>
            <IconButton
              variant="destructive-ghost"
              tooltip="Delete"
              label="Delete"
              onClick={(e) => { stop(e); void onTrash(thread.threadId) }}
            >
              <Trash2 size={15} />
            </IconButton>
          </div>
        </div>
      </EmailThreadContextMenu>
      {/* Drop the detail as soon as the row starts leaving — the collapse
          keyframe assumes row height, and the thread is being removed anyway. */}
      {isMounted && !isLeaving && (
        <ThreadDetail
          thread={thread}
          onClose={onCloseThread}
          hidden={!isSelected}
          keysDisabled={keysDisabled}
          onComposingChange={onComposingChange}
          onSetCategory={onSetCategory}
          labels={labels}
          onOpenNote={onOpenNote}
          onReminder={onReminder}
          muted={muted}
          onUnsubscribe={onUnsubscribe ? () => onUnsubscribe(thread) : undefined}
          onToggleMute={onToggleMute ? () => onToggleMute(thread.threadId) : undefined}
        />
      )}
    </div>
  )
})

// Free-text standing instructions for the email agent. Saved to
// config/email_instructions.md and injected into every classification /
// draft call as the highest-priority section of the system prompt.
function EmailInstructionsDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; onSaved?: () => void }) {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    window.ipc.invoke('gmail:getEmailInstructions', {})
      .then((res) => { if (!cancelled) setText(res.instructions) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [open])

  const save = async () => {
    setSaving(true)
    try {
      const result = await window.ipc.invoke('gmail:setEmailInstructions', { instructions: text })
      if (result.ok) {
        analytics.emailInstructionsSaved()
        toast.success('Instructions saved — they apply to every email from now on.')
        onOpenChange(false)
        onSaved?.()
      } else {
        toast.error(`Could not save: ${result.error ?? 'unknown error'}`)
      }
    } catch (err) {
      toast.error(`Could not save: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="font-sans">
        <DialogTitle className="text-lg font-semibold">Email agent instructions</DialogTitle>
        <p className="text-base text-muted-foreground">
          Standing instructions for how your email is labeled, prioritized, and how draft replies are written.
          The agent follows these over its defaults, on every new email. You can also define your own labels
          here — e.g. “Create a label Clients for emails from active client accounts.”
        </p>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={loading}
          rows={10}
          maxLength={8000}
          placeholder={
            'Examples:\n' +
            '- Emails from my investors are always important.\n' +
            '- Investor updates I receive are direct emails, not news.\n' +
            '- Never draft replies to recruiters or cold outreach.\n' +
            '- Keep drafts short and casual; sign off with my first name.\n' +
            '- Payment failure alerts are important; other billing emails are receipts.\n' +
            '- Create a label "Customers" for emails from paying customers.'
          }
          className="min-h-[220px]"
        />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving || loading}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const MAX_KEPT_OPEN = 5
const WARM_DEBOUNCE_MS = 90
// One undo toast: each archive or delete replaces the last one's.
const UNDO_TOAST_ID = 'email-undo'
const VIP_TOAST_ID = 'email-vip'
const SPLIT_TOAST_ID = 'email-split'
const PAGE_SIZE = 25
// Duration of the row slide-out on archive/trash — matches gmail-row-leave.
const ROW_LEAVE_MS = 160
// Sticky .gmail-list-header height — rows scrolled to the top stay clear of it.
const LIST_STICKY_HEADER_PX = 32

function listScrollerFor(row: HTMLElement): HTMLElement | null {
  const list = row.closest('.gmail-list')
  return list instanceof HTMLElement ? list : null
}
type InboxSection = 'important' | 'other'

interface SectionState {
  threads: GmailThread[]
  nextCursor: string | null
  hasReachedEnd: boolean
  loadingPage: boolean
}

const initialSectionState: SectionState = {
  threads: [],
  nextCursor: null,
  hasReachedEnd: false,
  loadingPage: false,
}

// Module-level survives unmount/remount within the renderer process — so switching
// panels and coming back doesn't reload from scratch.
let persistedImportant: SectionState | null = null
let persistedOther: SectionState | null = null
// Last-loaded drafts, kept across EmailView remounts so reopening is instant.
let persistedDrafts: GmailThread[] | null = null

function clearLoadingFlag(state: SectionState | null): SectionState {
  if (!state) return initialSectionState
  return { ...state, loadingPage: false }
}

export type EmailViewProps = {
  /** If provided, the view opens with this thread already expanded. */
  initialThreadId?: string | null
  /** Bump to re-focus on the same threadId after navigating away inside the view. */
  threadIdVersion?: number
  /** Query to load into the search box (e.g. the assistant's read-view email search). */
  initialSearchQuery?: string | null
  /** Bump to re-apply the same search query. */
  searchQueryVersion?: number
  /** Opens a knowledge note (workspace-relative path) — enables the "people on
   *  this email with a note" strip in the thread view. */
  onOpenNote?: (path: string) => void
  /** Opens the app's own search palette, which Mod+K reaches through the email palette here. */
  onOpenAppSearch?: () => void
}

export function EmailView({ initialThreadId, threadIdVersion, initialSearchQuery, searchQueryVersion, onOpenNote, onOpenAppSearch }: EmailViewProps = {}) {
  const [important, setImportant] = useState<SectionState>(() => clearLoadingFlag(persistedImportant))
  const [other, setOther] = useState<SectionState>(() => clearLoadingFlag(persistedOther))
  const hadPersistedDataOnMount = useRef(persistedImportant !== null)
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(initialThreadId ?? null)
  const [openedThreadIds, setOpenedThreadIds] = useState<string[]>(initialThreadId ? [initialThreadId] : [])
  // Warmed details (2026-12-20, next-thread prefetch): mounted hidden before
  // they are opened, so j/k + Enter and auto-advance reveal a painted thread.
  const [warmThreadIds, setWarmThreadIds] = useState<readonly string[]>([])
  // Guarded by the applied version, not effect identity: the view is kept
  // alive in an <Activity> while hidden, and effects re-run on every re-show —
  // the deep link must apply once per version bump, not once per re-show.
  const appliedThreadVersionRef = useRef<number | null>(null)
  useEffect(() => {
    if (appliedThreadVersionRef.current === (threadIdVersion ?? 0)) return
    appliedThreadVersionRef.current = threadIdVersion ?? 0
    setSelectedThreadId(initialThreadId ?? null)
    setFocusedThreadId(initialThreadId ?? null)
    if (initialThreadId) {
      setOpenedThreadIds((prev) => {
        const without = prev.filter((id) => id !== initialThreadId)
        return [...without, initialThreadId].slice(-MAX_KEPT_OPEN)
      })
    }
  }, [initialThreadId, threadIdVersion])
  const [refreshing, setRefreshing] = useState(!hadPersistedDataOnMount.current)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  // Externally-driven search (assistant read-view email query): load it into
  // the search box so the debounced full-mailbox search below runs — matched
  // threads get real rows even when they're not in the synced inbox.
  const appliedSearchVersionRef = useRef<number | null>(null)
  useEffect(() => {
    if (appliedSearchVersionRef.current === (searchQueryVersion ?? 0)) return
    appliedSearchVersionRef.current = searchQueryVersion ?? 0
    const q = initialSearchQuery?.trim()
    if (q) setQuery(q)
  }, [initialSearchQuery, searchQueryVersion])
  const [composeOpen, setComposeOpen] = useState(false)
  // Who a new message is to when the contact drawer's Email opened it.
  const [composeTo, setComposeTo] = useState<string[] | undefined>(undefined)
  // Stable so the open composer isn't re-rendered on every inbox sync tick.
  const closeCompose = useCallback(() => { setComposeOpen(false); setComposeTo(undefined) }, [])
  // The contact drawer (2026-12-20, Shift+I): open or not, and which person on
  // the thread it shows (null: the one v acts on, lib/email-contact).
  const [contactOpen, setContactOpen] = useState(false)
  const [contactEmail, setContactEmail] = useState<string | null>(null)
  // Inbox vs Drafts. Drafts are fetched live (they're not in the inbox cache).
  const [view, setView] = useState<'inbox' | 'drafts'>('inbox')
  // Which inbox sections the rail shows: both, Important only, Reply ready
  // (threads with a classifier-drafted reply, across both sections), or
  // Everything else only. Purely a render subset — both sections stay loaded
  // either way.
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all')
  // VIP senders (2026-12-18, Split Inbox / VIP triage): addresses and @domains
  // whose threads core always lists in Important. null until loaded, when the
  // vip flag core stamped on each thread stands in.
  const [vips, setVips] = useState<string[] | null>(null)
  const [vipUnreadIds, setVipUnreadIds] = useState<string[]>([])
  useEffect(() => {
    let live = true
    window.ipc.invoke('gmail:getVips', {})
      .then((res) => { if (live) setVips(res.entries) })
      .catch((err) => console.warn('[Gmail] VIP list failed to load:', err))
    return () => { live = false }
  }, [])
  const isVipThread = useCallback((thread: GmailThread) => (
    vips ? threadVipEntry([thread.from, ...thread.messages.map((m) => m.from)], vips) !== null : thread.vip === true
  ), [vips])
  // Custom splits (2026-12-19, Custom Split Inboxes): saved filters shown as
  // tabs after VIP (core email/splits.ts). A thread lists in VIP first, then
  // the first enabled split that matches (shared threadSplitId).
  const [splits, setSplits] = useState<EmailSplit[]>([])
  const [splitUnreadIds, setSplitUnreadIds] = useState<Record<string, string[]>>({})
  useEffect(() => {
    let live = true
    window.ipc.invoke('gmail:getSplits', {})
      .then((res) => { if (live) setSplits(res.splits) })
      .catch((err) => console.warn('[Gmail] splits failed to load:', err))
    return () => { live = false }
  }, [])
  const shownSplits = useMemo(() => activeSplits(splits), [splits])
  const splitOfThread = useCallback(
    // Before the VIP list loads, core's vip stamp stands in for it.
    (thread: GmailThread) => (!vips && thread.vip ? null : threadSplitId(thread, shownSplits, vips ?? [])),
    [shownSplits, vips],
  )
  const tabs = useMemo(() => inboxTabs(shownSplits.map((s) => s.id)), [shownSplits])
  // Filter rail collapse, persisted like the Spaces rail.
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem('email:railOpen') !== '0')
  const toggleRail = useCallback(() => {
    setRailOpen((prev) => {
      localStorage.setItem('email:railOpen', prev ? '0' : '1')
      return !prev
    })
  }, [])
  // Category filter for "Everything else" (null = all) + whole-section counts
  // from the last backend response, which drive the filter pills.
  const [otherCategory, setOtherCategory] = useState<string | null>(null)
  const otherCategoryRef = useRef<string | null>(null)
  otherCategoryRef.current = otherCategory
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({})
  // Rail clicks map onto the existing view/filter state — the list re-subsets
  // immediately (category changes refetch via the otherCategory effect below).
  const selectRail = useCallback((sel: EmailRailSelection) => {
    if (sel.kind === 'drafts') {
      setView('drafts')
      return
    }
    setView('inbox')
    if (sel.kind === 'other') {
      setInboxFilter('other')
      setOtherCategory(sel.category ?? null)
      return
    }
    if (sel.kind === 'split') {
      setInboxFilter(splitView(sel.id))
      setOtherCategory(null)
      return
    }
    setInboxFilter(sel.kind)
    setOtherCategory(null)
  }, [])
  const [bulkArchiving, setBulkArchiving] = useState(false)
  const [drafts, setDrafts] = useState<GmailThread[]>(() => persistedDrafts ?? [])
  const [draftsLoading, setDraftsLoading] = useState(false)
  const [draftsError, setDraftsError] = useState<string | null>(null)
  const [editingDraft, setEditingDraft] = useState<GmailThread | null>(null)
  // Outbox (2026-12-19): sends queued on this machine (core knowledge/email/outbox.ts).
  const [outbox, setOutbox] = useState<OutboxItemInfo[]>([])
  const outboxRef = useRef<OutboxItemInfo[]>([])
  // Items the user discarded, so their leaving isn't announced as "Sent".
  const outboxDiscardedRef = useRef<Set<string>>(new Set())
  const [editingOutbox, setEditingOutbox] = useState<{
    queueId: string
    thread: GmailThread
    attachments?: Array<{ filename: string; mimeType: string; contentBase64: string }>
  } | null>(null)
  const online = useOnline()
  // Server-side search across the whole Gmail mailbox (results indexed locally).
  const [searchResults, setSearchResults] = useState<GmailThread[]>([])
  // The query searchResults answer, so a previous query's results never mix
  // into the instant hits for the current one.
  const [searchResultsQuery, setSearchResultsQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const searchEpoch = useRef(0)
  // Gmail sync uses the native Google OAuth connection.
  const [emailConnection, setEmailConnection] = useState<GmailConnectionStatus | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  // Label registry (built-ins + user-defined). Fetched on mount and again
  // after the instructions dialog saves, since saving can create labels.
  const [emailLabels, setEmailLabels] = useState<EmailLabelInfo[]>(BUILTIN_LABELS)
  const refreshLabels = useCallback(async () => {
    try {
      const res = await window.ipc.invoke('gmail:getEmailLabels', {})
      if (res.labels?.length) setEmailLabels(res.labels)
    } catch { /* keep built-ins */ }
  }, [])
  useEffect(() => { void refreshLabels() }, [refreshLabels])
  // Keyboard navigation: the j/k focus cursor over the visible rows, plus the
  // "?" shortcuts overlay. lastFocusedIndexRef remembers the cursor's position
  // so it can re-anchor when the focused row disappears (archive/trash/reload).
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  // Set while the visible ThreadDetail's inline composer is open; list
  // shortcuts stay inert so typing a reply can't archive threads.
  const [activeThreadComposing, setActiveThreadComposing] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const lastFocusedIndexRef = useRef(0)
  const listModeRef = useRef<string | null>(null)
  // Timestamp of a pending "g" for the two-key g→i / g→d sequences.
  const gPendingRef = useRef(0)
  // Threads snoozed right now (core knowledge/email/snooze.ts), soonest wake
  // first, for the Snoozed view and the wake timer.
  const [snoozed, setSnoozed] = useState<GmailThread[]>([])
  // The thread the `h` picker is open for, or every picked row for a batch.
  const [snoozeTarget, setSnoozeTarget] = useState<{ threadId: string; snoozedUntil?: string; threadIds?: string[] } | null>(null)
  // Multi-select (2026-12-19, lib/email-selection): rows picked with x,
  // Shift+J/K, Mod+A or Shift/Mod+click. Separate from the open thread
  // (selectedThreadId) and the j/k cursor (focusedThreadId); while any are
  // picked, the triage keys act on all of them.
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(() => new Set())
  // The last row picked by hand, where a Shift+click range starts.
  const pickAnchorRef = useRef<string | null>(null)
  // Muted threads (2026-12-20, core email/mute.ts): their ids, for the
  // banner and the Shift+M toggle on a thread opened from search or All mail.
  const [mutedIds, setMutedIds] = useState<ReadonlySet<string>>(() => new Set())
  const mutedIdsRef = useRef(mutedIds)
  useLayoutEffect(() => { mutedIdsRef.current = mutedIds }, [mutedIds])
  // The Muted view's rows (2026-12-20, `g m`), from each mute's kept copy.
  // Reloaded with the ids whenever email_muted.json changes, which is also
  // how a thread the sync unmuted (mail To: the user) leaves the view.
  const [muted, setMuted] = useState<GmailThread[]>([])
  const loadMuted = useCallback(async () => {
    try {
      const [ids, list] = await Promise.all([
        window.ipc.invoke('gmail:getMutedIds', {}),
        window.ipc.invoke('gmail:getMuted', {}),
      ])
      setMutedIds(new Set(ids.threadIds ?? []))
      setMuted(list.threads ?? [])
    } catch (err) {
      console.warn('[Email] muted list failed:', err)
    }
  }, [])
  useEffect(() => { void loadMuted() }, [loadMuted])
  const loadSnoozed = useCallback(async () => {
    try {
      const res = await window.ipc.invoke('gmail:getSnoozed', {})
      setSnoozed(res.threads ?? [])
    } catch (err) {
      console.warn('[Email] snoozed list failed:', err)
    }
  }, [])
  // Follow-up reminders (2026-12-19, core knowledge/email/reminders.ts): the
  // ones still waiting, soonest first, for the Reminders view and the timer
  // that brings a due one back. A due one comes back in Important itself.
  const [reminders, setReminders] = useState<GmailThread[]>([])
  // The thread the Mod+Shift+R picker is open for.
  const [reminderTarget, setReminderTarget] = useState<{ thread: GmailThread; reminderAt?: string } | null>(null)
  const [reminderTrigger, setReminderTrigger] = useState<ReminderTrigger>('no_reply')
  const loadReminders = useCallback(async () => {
    try {
      const res = await window.ipc.invoke('gmail:getReminders', {})
      setReminders(res.threads ?? [])
    } catch (err) {
      console.warn('[Email] reminders list failed:', err)
    }
  }, [])
  // Archived or deleted rows still inside their undo window (lib/email-undo):
  // kept in state, left out of every list.
  const [pendingThreadIds, setPendingThreadIds] = useState<ReadonlySet<string>>(() => new Set())
  // Read by the archive/delete callbacks at call time, so they stay stable.
  const selectedThreadIdRef = useRef<string | null>(null)
  const snoozedRef = useRef<GmailThread[]>([])
  // Reloads the inbox now, even with a thread open (the live reload waits for
  // it to close): unsnooze is the user's own act, so its result shows at once.
  // reloadFirstPage is declared further down; the ref reaches it.
  const reloadInboxRef = useRef<() => void>(() => {})
  const visibleListRef = useRef<GmailThread[]>([])
  // Rows currently animating out (archive/trash/draft-delete in flight).
  const [leavingThreadIds, setLeavingThreadIds] = useState<ReadonlySet<string>>(() => new Set())
  const markLeaving = useCallback((rowId: string, leaving: boolean) => {
    setLeavingThreadIds((prev) => {
      if (prev.has(rowId) === leaving) return prev
      const next = new Set(prev)
      if (leaving) next.add(rowId)
      else next.delete(rowId)
      return next
    })
  }, [])

  // Scheduled sends (core knowledge/email/scheduled.ts), shown on their drafts.
  type ScheduledSendInfo = { id: string; sendAt: string; draftId?: string; status: 'scheduled' | 'sending' | 'failed'; error?: string }
  const [scheduled, setScheduled] = useState<ScheduledSendInfo[]>([])
  const loadScheduled = useCallback(async () => {
    try {
      const res = await window.ipc.invoke('gmail:getScheduled', {})
      setScheduled(res.sends)
    } catch (err) {
      console.warn('[Email] scheduled list failed:', err)
    }
  }, [])
  const scheduledByDraft = useMemo(
    () => new Map(scheduled.filter((s) => s.draftId).map((s) => [s.draftId!, s])),
    [scheduled],
  )

  const loadOutbox = useCallback(async () => {
    try {
      const res = await window.ipc.invoke('gmail:getOutbox', {})
      // The drain loop sends in the background: say so when one goes.
      for (const gone of sentSince(outboxRef.current, res.items, outboxDiscardedRef.current)) {
        toast.success(`Sent “${gone.subject || '(No subject)'}” from the outbox.`)
      }
      outboxRef.current = res.items
      setOutbox(res.items)
    } catch (err) {
      console.warn('[Email] outbox list failed:', err)
    }
  }, [])
  useEffect(() => { void loadOutbox() }, [loadOutbox])
  // Back online: try what is queued now rather than waiting out the backoff.
  useEffect(() => {
    if (!online) return
    void window.ipc.invoke('gmail:outboxDrain', { force: true }).catch(() => { /* Best effort: the core loop retries on its own */ })
  }, [online])

  const retryOutbox = useCallback(async (queueId: string) => {
    const res = await window.ipc.invoke('gmail:outboxRetry', { queueId })
    if (!res.ok) toast.error(`Could not retry: ${res.error ?? 'unknown error'}`)
    void loadOutbox()
  }, [loadOutbox])
  const retryAllOutbox = useCallback(async () => {
    for (const item of outboxRef.current) {
      // Held-for-edit items wait for their own Retry: the edit may be half done.
      if (item.status === 'queued' || item.status === 'failed') {
        await window.ipc.invoke('gmail:outboxRetry', { queueId: item.queueId }).catch(failed('Could not retry'))
      }
    }
    void window.ipc.invoke('gmail:outboxDrain', { force: true }).catch(() => { /* Best effort: the core loop retries on its own */ })
    void loadOutbox()
  }, [loadOutbox])
  const discardOutbox = useCallback(async (queueId: string) => {
    outboxDiscardedRef.current.add(queueId)
    const res = await window.ipc.invoke('gmail:outboxCancel', { queueId })
    if (!res.ok) {
      outboxDiscardedRef.current.delete(queueId)
      toast.error(`Could not discard: ${res.error ?? 'unknown error'}`)
    } else {
      toast('Discarded. It won’t be sent.')
    }
    void loadOutbox()
  }, [loadOutbox])
  // Edit draft: the queued message opens in the composer; sending it there
  // replaces the queued copy, which stays in the outbox until then.
  const editOutbox = useCallback(async (queueId: string) => {
    const res = await window.ipc.invoke('gmail:outboxEdit', { queueId })
    if (!res.ok || !res.item) {
      toast.error(`Could not edit: ${res.error ?? 'unknown error'}`)
      return
    }
    const p = res.item.payload
    const now = new Date().toISOString()
    setEditingOutbox({
      queueId,
      attachments: p.attachments,
      thread: {
        threadId: p.threadId ?? `outbox-${queueId}`,
        subject: p.subject,
        to: p.to,
        date: now,
        draftId: res.item.draftId,
        messages: [{
          id: `outbox-${queueId}`,
          from: emailConnection?.email ?? '',
          to: p.to,
          cc: p.cc,
          date: now,
          subject: p.subject,
          body: p.bodyText,
          bodyHtml: p.bodyHtml,
          inReplyToHeader: p.inReplyTo,
          referencesHeader: p.references,
        }],
      } as GmailThread,
    })
    void loadOutbox()
  }, [loadOutbox, emailConnection?.email])
  const outboxActions = useMemo<OutboxActions>(() => ({
    items: outbox,
    online,
    retry: (id) => { void retryOutbox(id) },
    edit: (id) => { void editOutbox(id) },
    discard: (id) => { void discardOutbox(id) },
  }), [outbox, online, retryOutbox, editOutbox, discardOutbox])

  const loadDrafts = useCallback(async () => {
    setDraftsLoading(true)
    setDraftsError(null)
    try {
      const res = await window.ipc.invoke('gmail:getDrafts', {})
      if (res.error) setDraftsError(res.error)
      setDrafts(res.threads ?? [])
    } catch (err) {
      setDraftsError(err instanceof Error ? err.message : String(err))
    } finally {
      setDraftsLoading(false)
    }
  }, [])

  // Load drafts when the Drafts view is opened.
  useEffect(() => {
    if (view === 'drafts') {
      void loadDrafts()
      void loadScheduled()
    }
  }, [view, loadDrafts, loadScheduled])

  // Opening a scheduled draft to edit it takes it off the schedule (as
  // Superhuman does): the queued copy would otherwise go out without the edits.
  const openDraft = useCallback((thread: GmailThread) => {
    const pending = thread.draftId ? scheduledByDraft.get(thread.draftId) : undefined
    if (pending) {
      void window.ipc.invoke('gmail:cancelScheduled', { id: pending.id }).then(() => {
        void loadScheduled()
        toast('Unscheduled while you edit. Schedule it again when you’re done.')
      })
    }
    setEditingDraft(thread)
  }, [scheduledByDraft, loadScheduled])

  const cancelScheduledAction = useCallback(async (id: string) => {
    const res = await window.ipc.invoke('gmail:cancelScheduled', { id })
    if (!res.ok) toast.error(`Could not cancel: ${res.error ?? 'unknown error'}`)
    else toast('Schedule cancelled. The message stays in Drafts.')
    void loadScheduled()
  }, [loadScheduled])

  const retryScheduledAction = useCallback(async (id: string) => {
    const res = await window.ipc.invoke('gmail:retryScheduled', { id })
    if (!res.ok) toast.error(`Could not retry: ${res.error ?? 'unknown error'}`)
    else toast('Sending again within a minute.')
    void loadScheduled()
  }, [loadScheduled])

  // Debounced full-mailbox search. Each keystroke bumps an epoch so stale
  // responses are ignored; an empty query clears results.
  useEffect(() => {
    const q = query.trim()
    searchEpoch.current += 1
    const epoch = searchEpoch.current
    if (!q) {
      setSearchResults([])
      setSearchResultsQuery('')
      setSearchError(null)
      setSearching(false)
      return
    }
    setSearching(true)
    const handle = window.setTimeout(async () => {
      try {
        const res = await window.ipc.invoke('gmail:search', { query: q, limit: 100 })
        analytics.emailSearched()
        if (searchEpoch.current !== epoch) return
        setSearchError(res.error ?? null)
        setSearchResults(res.threads ?? [])
        setSearchResultsQuery(q)
      } catch (err) {
        if (searchEpoch.current === epoch) setSearchError(err instanceof Error ? err.message : String(err))
      } finally {
        if (searchEpoch.current === epoch) setSearching(false)
      }
    }, 400)
    return () => window.clearTimeout(handle)
  }, [query])

  const deleteDraftAction = useCallback(async (thread: GmailThread) => {
    const id = thread.draftId
    if (!id) return
    // A deleted draft must not still go out on schedule.
    const pending = scheduledByDraft.get(id)
    if (pending) void window.ipc.invoke('gmail:cancelScheduled', { id: pending.id }).then(() => loadScheduled())
    // Slide the row out before dropping it from the list.
    markLeaving(id, true)
    await new Promise((resolve) => window.setTimeout(resolve, ROW_LEAVE_MS))
    setDrafts((prev) => prev.filter((d) => d.draftId !== id))
    markLeaving(id, false)
    try {
      await window.ipc.invoke('gmail:deleteDraft', { draftId: id })
    } catch (err) {
      toast.error(`Could not delete draft: ${err instanceof Error ? err.message : String(err)}`)
      void loadDrafts()
    }
  }, [loadDrafts, markLeaving, scheduledByDraft, loadScheduled])

  // Closing the draft composer may have edited/sent/deleted it — refresh.
  const closeDraftEditor = useCallback(() => {
    setEditingDraft(null)
    void loadDrafts()
    void loadScheduled()
  }, [loadDrafts, loadScheduled])

  useEffect(() => {
    let cancelled = false
    const check = async () => {
      try {
        const status = await window.ipc.invoke('gmail:getConnectionStatus', {})
        if (!cancelled) setEmailConnection(status)
      } catch {
        if (!cancelled) {
          setEmailConnection({
            connected: false,
            hasRequiredScope: false,
            missingScopes: [],
            email: null,
          })
        }
      }
    }
    void check()
    const cleanupOAuthConnect = window.ipc.on('oauth:didConnect', () => { void check() })
    return () => {
      cancelled = true
      cleanupOAuthConnect()
    }
  }, [])

  useEffect(() => { persistedImportant = important }, [important])
  useEffect(() => { persistedOther = other }, [other])
  useEffect(() => { persistedDrafts = drafts }, [drafts])

  const setSection = useCallback((section: InboxSection, updater: (prev: SectionState) => SectionState) => {
    if (section === 'important') setImportant(updater)
    else setOther(updater)
  }, [])

  const updateThreadInState = useCallback((threadId: string, updater: (t: GmailThread) => GmailThread) => {
    const mapSection = (prev: SectionState): SectionState => ({
      ...prev,
      threads: prev.threads.map((t) => (t.threadId === threadId ? updater(t) : t)),
    })
    setImportant(mapSection)
    setOther(mapSection)
    setSearchResults((prev) => prev.map((t) => (t.threadId === threadId ? updater(t) : t)))
  }, [])

  const removeThreadFromState = useCallback((threadId: string) => {
    const filterSection = (prev: SectionState): SectionState => ({
      ...prev,
      threads: prev.threads.filter((t) => t.threadId !== threadId),
    })
    setImportant(filterSection)
    setOther(filterSection)
    setSearchResults((prev) => prev.filter((t) => t.threadId !== threadId))
    setSnoozed((prev) => prev.filter((t) => t.threadId !== threadId))
    setSelectedThreadId((current) => (current === threadId ? null : current))
    setOpenedThreadIds((prev) => prev.filter((id) => id !== threadId))
  }, [])

  const markThreadReadAction = useCallback(async (threadId: string, read: boolean = true) => {
    updateThreadInState(threadId, (t) => ({
      ...t,
      unread: !read,
      messages: t.messages.map((m) => ({ ...m, unread: !read })),
    }))
    try {
      const result = await window.ipc.invoke('gmail:markThreadRead', { threadId, read })
      // Marking read happens automatically on open; only the explicit
      // mark-as-unread gesture is worth an event.
      if (!read) analytics.emailMarkedUnread()
      if (!result.ok && result.error) console.warn('[Gmail] mark-read failed:', result.error)
    } catch (err) {
      // Best effort: the row already shows it read; the next sync settles it.
      console.warn('[Gmail] mark-read failed:', err)
    }
  }, [updateThreadInState])

  // User flips a thread's verdict: sticky on the thread + recorded as a
  // correction the importance classifier learns from. The row slides out of
  // its current section and lands on top of the other one.
  // `quiet` (a batch, 2026-12-19): no toast of its own; the batch says it once.
  const setImportanceAction = useCallback(async (threadId: string, importance: 'important' | 'other', options: { quiet?: boolean } = {}) => {
    const source = [...important.threads, ...other.threads].find((t) => t.threadId === threadId)
    // A VIP's thread is Important whatever else says so; marking it not
    // important would teach the classifier and change nothing on screen.
    if (importance === 'other' && source && isVipThread(source)) {
      if (!options.quiet) toast('From a VIP, so always important. Press V to remove the sender.')
      return
    }
    markLeaving(threadId, true)
    try {
      const [result] = await Promise.all([
        window.ipc.invoke('gmail:setImportance', { threadId, importance }),
        new Promise((resolve) => window.setTimeout(resolve, ROW_LEAVE_MS)),
      ])
      if (result.ok) {
        analytics.emailImportanceChanged(importance)
        const from = importance === 'important' ? 'other' as const : 'important' as const
        setSection(from, (prev) => ({ ...prev, threads: prev.threads.filter((t) => t.threadId !== threadId) }))
        if (source) {
          setSection(importance, (prev) => ({
            ...prev,
            threads: [source, ...prev.threads.filter((t) => t.threadId !== threadId)],
          }))
        }
        if (!options.quiet) toast.success(importance === 'important' ? 'Marked important — noted for future emails.' : 'Marked not important — noted for future emails.')
      } else if (result.error) {
        toast.error(`Could not update importance: ${result.error}`)
      }
    } catch (err) {
      toast.error(`Could not update importance: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      markLeaving(threadId, false)
    }
  }, [important.threads, other.threads, markLeaving, setSection, isVipThread])

  // User corrects a thread's category: sticky on the thread + recorded as a
  // correction the classifier learns from (few-shot).
  const setCategoryAction = useCallback(async (threadId: string, category: EmailCategory) => {
    try {
      const result = await window.ipc.invoke('gmail:setCategory', { threadId, category })
      if (result.ok) {
        analytics.emailCategoryChanged(category)
        updateThreadInState(threadId, (t) => ({ ...t, category }))
        setCategoryCounts((prev) => {
          const next = { ...prev }
          // Only 'other'-section threads are counted; adjust optimistically and
          // let the next backend response correct any drift.
          const prevCat = [...important.threads, ...other.threads].find((t) => t.threadId === threadId)?.category ?? 'unclassified'
          if (other.threads.some((t) => t.threadId === threadId)) {
            next[prevCat] = Math.max(0, (next[prevCat] ?? 1) - 1)
            next[category] = (next[category] ?? 0) + 1
          }
          return next
        })
        toast.success(`Filed as ${labelNameFor(emailLabels, category)} — noted for similar emails.`)
      } else if (result.error) {
        toast.error(`Could not update category: ${result.error}`)
      }
    } catch (err) {
      toast.error(`Could not update category: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [updateThreadInState, important.threads, other.threads, emailLabels])

  // Open a thread (never closes it): selects it, keeps its detail mounted and
  // marks it read. Auto-advance and undo open threads this way.
  const openThread = useCallback((thread: GmailThread) => {
    setFocusedThreadId(thread.threadId)
    setSelectedThreadId(thread.threadId)
    analytics.emailThreadOpened()
    setOpenedThreadIds((prev) => {
      const without = prev.filter((id) => id !== thread.threadId)
      return [...without, thread.threadId].slice(-MAX_KEPT_OPEN)
    })
    if (thread.unread) void markThreadReadAction(thread.threadId)
  }, [markThreadReadAction])

  const toggleThread = useCallback((thread: GmailThread) => {
    if (selectedThreadIdRef.current === thread.threadId) {
      setFocusedThreadId(thread.threadId)
      setSelectedThreadId(null)
      return
    }
    openThread(thread)
  }, [openThread])

  // ── Archive / delete with undo (2026-12-18, Superhuman triage) ─────────────
  // The row leaves at once and, if it was open, the next thread opens in its
  // place; the mailbox change waits out UNDO_WINDOW_MS (lib/email-undo) so
  // `z` or the toast's Undo can bring the row back. Held rows stay in state,
  // hidden by pendingThreadIds, so undo restores them where they were.
  // Set on pagehide: the page will not see answers to calls it starts now.
  const unloadingRef = useRef(false)
  const commitThreadAction = useCallback(async (action: PendingThreadAction) => {
    const verb = action.kind === 'archive' ? 'Archive' : action.kind === 'snooze' ? 'Snooze' : action.kind === 'mute' ? 'Mute' : 'Delete'
    try {
      const result = action.kind === 'snooze'
        ? await window.ipc.invoke('gmail:snoozeThread', { threadId: action.threadId, until: action.until ?? '' })
        // Mute is recorded first, so a failed archive still keeps it out of the inbox.
        // The page is going away (reload, window close): it will not live to
        // see the mute's answer, so send the archive alongside it (2026-12-21).
        : action.kind === 'mute' && unloadingRef.current
        ? await Promise.all([
          window.ipc.invoke('gmail:muteThread', { threadId: action.threadId }),
          window.ipc.invoke('gmail:archiveThread', { threadId: action.threadId }),
        ]).then(([muted, archived]) => (muted.ok ? archived : muted))
        : action.kind === 'mute'
        ? await window.ipc.invoke('gmail:muteThread', { threadId: action.threadId }).then((muted) => {
          if (!muted.ok) return muted
          setMutedIds((prev) => new Set(prev).add(action.threadId))
          return window.ipc.invoke('gmail:archiveThread', { threadId: action.threadId })
        })
        : await window.ipc.invoke(
          action.kind === 'archive' ? 'gmail:archiveThread' : 'gmail:trashThread',
          { threadId: action.threadId },
        )
      if (result.ok) {
        if (action.kind === 'archive') analytics.emailArchived()
        else if (action.kind === 'snooze') analytics.emailSnoozed()
        // Mute was counted as a trash until 2026-12-20 (state-clash pass).
        else if (action.kind === 'mute') analytics.emailMuted()
        else analytics.emailTrashed()
        removeThreadFromState(action.threadId)
        if (action.kind === 'snooze') void loadSnoozed()
        // Core's muteThread also drops the thread's reminder and snooze
        // (2026-12-20), so both lists reload and the wake timer forgets them.
        if (action.kind === 'mute') {
          void loadMuted()
          void loadReminders()
          void loadSnoozed()
        }
        // Archive or delete is "done" with a reminder that came due; a waiting
        // one stays, as archiving right after sending is the usual way.
        else void window.ipc.invoke('gmail:clearReminder', { threadId: action.threadId, onlyIfDue: true }).catch(() => { /* Best effort: it can be dismissed by hand */ })
        // A flush on unmount lands after the state is gone; drop the thread
        // from the persisted snapshot too, or it comes back on remount.
        const drop = (state: SectionState | null) => state && ({ ...state, threads: state.threads.filter((t) => t.threadId !== action.threadId) })
        persistedImportant = drop(persistedImportant)
        persistedOther = drop(persistedOther)
      } else {
        toast.error(`${verb} failed: ${result.error ?? 'unknown error'}`)
      }
    } catch (err) {
      toast.error(`${verb} failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setPendingThreadIds((prev) => {
        if (!prev.has(action.threadId)) return prev
        const next = new Set(prev)
        next.delete(action.threadId)
        return next
      })
    }
  }, [removeThreadFromState, loadSnoozed, loadMuted, loadReminders])

  const commitThreadActionRef = useRef(commitThreadAction)
  useLayoutEffect(() => { commitThreadActionRef.current = commitThreadAction }, [commitThreadAction])
  const [pendingActions] = useState(() => createPendingThreadActions(
    (action) => commitThreadActionRef.current(action),
    undefined,
    // Main holds a quit while this is non-zero (2026-12-21, flush on quit).
    { onBusyChange: (count) => { void window.ipc.invoke('email:heldCount', { count }).catch(() => {}) } },
  ))
  // Leaving the email view sends whatever is still held.
  useEffect(() => () => { void pendingActions.flushAll() }, [pendingActions])
  // Quitting: main asks for everything held and waits for our answer, which
  // comes once the mailbox calls have finished (mute's two included).
  useEffect(() => window.ipc.on('email:flushPending', ({ requestId }) => {
    void pendingActions.flushAll().finally(() => {
      void window.ipc.invoke('email:pendingFlushed', { requestId }).catch(() => {})
    })
  }), [pendingActions])
  // Reload or window close: no unmount runs, and nothing can be awaited, so
  // send what is held now. Main tracks those calls, so tell it this page
  // holds nothing any more. pagehide, not beforeunload: another handler can
  // cancel beforeunload, and the page would then live on in unloading mode.
  useEffect(() => {
    const onPageHide = () => {
      if (pendingActions.busy === 0) return
      unloadingRef.current = true
      void pendingActions.flushAll()
      void window.ipc.invoke('email:heldCount', { count: 0 }).catch(() => {})
    }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [pendingActions])

  // One `z` undoes a whole batch (its actions share a group), and the batch
  // comes back picked, so a slip of `e` can become `h` without re-picking.
  const undoLastThreadAction = useCallback((): boolean => {
    const actions = pendingActions.undoLastGroup()
    if (actions.length === 0) return false
    toast.dismiss(UNDO_TOAST_ID)
    setPendingThreadIds((prev) => {
      const next = new Set(prev)
      for (const action of actions) next.delete(action.threadId)
      return next
    })
    setFocusedThreadId(actions[0].threadId)
    if (actions.length > 1) setPickedIds(new Set(actions.map((a) => a.threadId)))
    const opened = actions.find((a) => a.wasOpen)
    if (opened) {
      setSelectedThreadId(opened.threadId)
      setOpenedThreadIds((prev) => [...prev.filter((id) => id !== opened.threadId), opened.threadId].slice(-MAX_KEPT_OPEN))
    }
    return true
  }, [pendingActions])

  const holdThreadAction = useCallback(async (threadId: string, kind: ThreadActionKind, until?: Date, notice?: string) => {
    if (pendingActions.has(threadId)) return
    const wasOpen = selectedThreadIdRef.current === threadId
    const next = wasOpen ? neighbourAfterRemoval(visibleListRef.current, threadId) : null
    markLeaving(threadId, true)
    await new Promise((resolve) => window.setTimeout(resolve, ROW_LEAVE_MS))
    setPendingThreadIds((prev) => new Set(prev).add(threadId))
    markLeaving(threadId, false)
    if (wasOpen && selectedThreadIdRef.current === threadId) {
      if (next) openThread(next)
      else setSelectedThreadId(null)
    }
    pendingActions.add({ threadId, kind, wasOpen, until: until?.toISOString() })
    const message = notice ?? (kind === 'archive' ? 'Archived'
      : kind === 'snooze' && until ? `Snoozed until ${formatSnoozeTime(until, new Date())}`
      : kind === 'mute' ? 'Muted. Replies will skip the inbox'
      : 'Moved to trash')
    toast(message, {
      id: UNDO_TOAST_ID,
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { undoLastThreadAction() } },
    })
  }, [markLeaving, openThread, undoLastThreadAction, pendingActions])

  // A batch archive, delete or snooze: the rows leave together, one toast
  // counts them, and one `z` brings them all back. If the open thread is in
  // the batch, the next row outside it opens in its place.
  const holdBatchAction = useCallback(async (threadIds: string[], kind: ThreadActionKind, until?: Date) => {
    const ids = threadIds.filter((id) => !pendingActions.has(id))
    if (ids.length === 0) return
    if (ids.length === 1) {
      setPickedIds(new Set())
      await holdThreadAction(ids[0], kind, until)
      return
    }
    const leaving = new Set(ids)
    const openId = selectedThreadIdRef.current
    const wasOpenId = openId && leaving.has(openId) ? openId : null
    const next = wasOpenId ? neighbourAfterBatch(visibleListRef.current, wasOpenId, leaving) : null
    setPickedIds(new Set())
    for (const id of ids) markLeaving(id, true)
    await new Promise((resolve) => window.setTimeout(resolve, ROW_LEAVE_MS))
    setPendingThreadIds((prev) => {
      const out = new Set(prev)
      for (const id of ids) out.add(id)
      return out
    })
    for (const id of ids) markLeaving(id, false)
    if (wasOpenId && selectedThreadIdRef.current === wasOpenId) {
      if (next) openThread(next)
      else setSelectedThreadId(null)
    }
    const group = `batch-${Date.now()}-${ids[0]}`
    for (const id of ids) pendingActions.add({ threadId: id, kind, wasOpen: id === wasOpenId, until: until?.toISOString(), group })
    const what = conversations(ids.length)
    const message = kind === 'archive' ? `Archived ${what}`
      : kind === 'snooze' && until ? `Snoozed ${what} until ${formatSnoozeTime(until, new Date())}`
      : kind === 'mute' ? `Muted ${what}`
      : `Moved ${what} to trash`
    toast(message, {
      id: UNDO_TOAST_ID,
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { undoLastThreadAction() } },
    })
  }, [markLeaving, openThread, undoLastThreadAction, pendingActions, holdThreadAction])

  const archiveThreadAction = useCallback((threadId: string) => holdThreadAction(threadId, 'archive'), [holdThreadAction])
  const trashThreadAction = useCallback((threadId: string) => holdThreadAction(threadId, 'trash'), [holdThreadAction])

  // Shift+M (2026-12-20): mute archives with undo like `e`; on a muted thread
  // it unmutes at once, and the thread comes back with its next reply.
  // Unmute (one, or every picked row in the Muted view): no undo, as muting
  // again is one key away. The rows leave the Muted view at once.
  const unmuteThreadsAction = useCallback(async (threadIds: string[]) => {
    const failed: string[] = []
    for (const threadId of threadIds) {
      try {
        const res = await window.ipc.invoke('gmail:unmuteThread', { threadId })
        if (!res.ok) throw new Error(res.error ?? 'unknown error')
      } catch (err) {
        console.warn('[Email] unmute failed:', err)
        failed.push(threadId)
      }
    }
    const done = threadIds.filter((id) => !failed.includes(id))
    setMutedIds((prev) => {
      const next = new Set(prev)
      for (const id of done) next.delete(id)
      return next
    })
    setMuted((prev) => prev.filter((t) => !done.includes(t.threadId)))
    setPickedIds(new Set())
    if (failed.length > 0) toast.error(`Unmute failed for ${conversations(failed.length)}.`)
    else if (done.length === 1) toast('Unmuted. New replies will come to the inbox.')
    else toast(`Unmuted ${conversations(done.length)}. New replies will come to the inbox.`)
    void loadMuted()
  }, [loadMuted])

  const toggleMuteAction = useCallback(async (threadId: string) => {
    if (!mutedIdsRef.current.has(threadId)) {
      await holdThreadAction(threadId, 'mute')
      return
    }
    await unmuteThreadsAction([threadId])
  }, [holdThreadAction, unmuteThreadsAction])

  // Shift+U (2026-12-20): core unsubscribes (one-click POST, else a mail to
  // the list, else the sender's page, opened here), then the thread archives
  // with undo. Undo brings the thread back; the unsubscribe has already gone.
  const unsubscribeAction = useCallback(async (thread: GmailThread) => {
    if (!threadUnsubscribeTarget(thread.messages)) {
      toast('This conversation has no unsubscribe link.')
      return
    }
    const loadingId = toast.loading('Unsubscribing…')
    try {
      const res = await window.ipc.invoke('gmail:unsubscribe', { threadId: thread.threadId })
      toast.dismiss(loadingId)
      if (!res.ok) {
        toast.error(`Unsubscribe failed: ${res.error ?? 'unknown error'}`)
        return
      }
      if (res.method === 'browser' && res.url) window.open(res.url, '_blank', 'noopener')
      const notice = res.method === 'one-click' ? 'Unsubscribed and archived'
        : res.method === 'mailto' ? 'Unsubscribe email sent. Archived'
        : 'Finish unsubscribing in your browser. Archived'
      await holdThreadAction(thread.threadId, 'archive', undefined, notice)
    } catch (err) {
      toast.dismiss(loadingId)
      toast.error(`Unsubscribe failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [holdThreadAction])
  const openSnoozePicker = useCallback((threadId: string) => {
    const already = snoozedRef.current.find((t) => t.threadId === threadId)
    setSnoozeTarget({ threadId, snoozedUntil: already?.snoozedUntil })
  }, [])
  const pickSnooze = useCallback((until: Date) => {
    const target = snoozeTarget
    setSnoozeTarget(null)
    if (target?.threadIds) void holdBatchAction(target.threadIds, 'snooze', until)
    else if (target) void holdThreadAction(target.threadId, 'snooze', until)
  }, [snoozeTarget, holdThreadAction, holdBatchAction])
  const unsnoozeTarget = useCallback(async () => {
    const target = snoozeTarget
    setSnoozeTarget(null)
    if (!target) return
    try {
      const result = await window.ipc.invoke('gmail:unsnoozeThread', { threadId: target.threadId })
      if (!result.ok) {
        toast.error(`Unsnooze failed: ${result.error ?? 'unknown error'}`)
        return
      }
      setSnoozed((prev) => prev.filter((t) => t.threadId !== target.threadId))
      reloadInboxRef.current()
      toast.success('Back in your inbox.')
    } catch (err) {
      toast.error(`Unsnooze failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [snoozeTarget])

  // Mod+Shift+R on the open thread or the cursor row, or the banner's
  // Change / Remind again: set, move or remove the thread's reminder.
  const openReminderPicker = useCallback((thread: GmailThread) => {
    const waiting = reminders.find((t) => t.threadId === thread.threadId)
    setReminderTrigger('no_reply')
    setReminderTarget({ thread, reminderAt: thread.reminderAt ?? waiting?.reminderAt })
  }, [reminders])
  const pickReminder = useCallback(async (until: Date) => {
    const target = reminderTarget
    setReminderTarget(null)
    if (!target) return
    try {
      const res = await window.ipc.invoke('gmail:setReminder', {
        threadId: target.thread.threadId,
        remindAt: until.toISOString(),
        trigger: reminderTrigger,
        thread: target.thread,
      })
      if (!res.ok) {
        toast.error(`Reminder not set: ${res.error ?? 'unknown error'}`)
        return
      }
      analytics.emailReminderSet('thread')
      toast(`Reminder set for ${formatSnoozeTime(until, new Date())}${reminderTrigger === 'no_reply' ? ' if no reply' : ''}`)
      void loadReminders()
      reloadInboxRef.current()
    } catch (err) {
      toast.error(`Reminder not set: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [reminderTarget, reminderTrigger, loadReminders])
  const clearReminderFor = useCallback(async (threadId: string, reason: 'dismissed' | 'removed') => {
    try {
      const res = await window.ipc.invoke('gmail:clearReminder', { threadId })
      if (!res.ok) {
        toast.error(`Could not remove the reminder: ${res.error ?? 'unknown error'}`)
        return
      }
      analytics.emailReminderCleared(reason)
      setReminders((prev) => prev.filter((t) => t.threadId !== threadId))
      toast(reason === 'dismissed' ? 'Reminder dismissed' : 'Reminder removed')
      reloadInboxRef.current()
    } catch (err) {
      toast.error(`Could not remove the reminder: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])
  const reminderActionRef = useRef<(thread: GmailThread, action: 'edit' | 'dismiss') => void>(() => {})
  useLayoutEffect(() => {
    reminderActionRef.current = (thread, action) => {
      if (action === 'edit') openReminderPicker(thread)
      else void clearReminderFor(thread.threadId, thread.reminderDueAt ? 'dismissed' : 'removed')
    }
  }, [openReminderPicker, clearReminderFor])
  // Stable for the memoized rows.
  const onReminderStable = useCallback((thread: GmailThread, action: 'edit' | 'dismiss') => {
    reminderActionRef.current(thread, action)
  }, [])

  const prefetchedRef = useRef<Set<string>>(new Set())
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelHoverPrefetch = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }, [])

  const scheduleHoverPrefetch = useCallback((thread: GmailThread) => {
    cancelHoverPrefetch()
    if (prefetchedRef.current.has(thread.threadId)) return
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null
      prefetchedRef.current.add(thread.threadId)
      prefetchThreadImages(thread)
    }, PREFETCH_HOVER_MS)
  }, [cancelHoverPrefetch])

  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
  }, [])

  // Per-section load epochs so concurrent reloads of different sections don't
  // trample each other. (A single shared epoch caused Important's silent
  // reload to be discarded whenever Other was reloaded in the same tick.)
  const epochsRef = useRef<Record<InboxSection, number>>({ important: 0, other: 0 })

  const fetchSectionPage = useCallback(async (section: InboxSection, cursor?: string, limit: number = PAGE_SIZE) => {
    const result = section === 'important'
      ? await window.ipc.invoke('gmail:getImportant', { cursor, limit })
      : await window.ipc.invoke('gmail:getEverythingElse', {
          cursor,
          limit,
          category: otherCategoryRef.current ?? undefined,
        })
    // Counts describe the whole 'other' section regardless of filter/page —
    // keep the pills fresh on every response that carries them.
    if (section === 'other' && result.categoryCounts) {
      setCategoryCounts(result.categoryCounts)
    }
    // Likewise the VIP rail count, which spans all of Important. Only the
    // first page's is current enough to replace it.
    const vipUnread = section === 'important' && !cursor ? (result as { vipUnreadIds?: string[] }).vipUnreadIds : undefined
    if (vipUnread) setVipUnreadIds(vipUnread)
    const splitUnread = section === 'important' && !cursor ? (result as { splitUnreadIds?: Record<string, string[]> }).splitUnreadIds : undefined
    if (splitUnread) setSplitUnreadIds(splitUnread)
    return result
  }, [])

  const loadNextPage = useCallback(async (section: InboxSection) => {
    const current = section === 'important' ? important : other
    if (current.loadingPage || current.hasReachedEnd) return

    const epoch = epochsRef.current[section]
    setSection(section, (prev) => ({ ...prev, loadingPage: true }))
    try {
      const result = await fetchSectionPage(section, current.nextCursor ?? undefined)
      if (epoch !== epochsRef.current[section]) return
      setSection(section, (prev) => ({
        threads: [...prev.threads, ...result.threads],
        nextCursor: result.nextCursor,
        hasReachedEnd: result.nextCursor === null,
        loadingPage: false,
      }))
    } catch (err) {
      if (epoch !== epochsRef.current[section]) return
      console.warn(`[Gmail] page load failed for ${section}:`, err)
      setSection(section, (prev) => ({ ...prev, loadingPage: false }))
    }
  }, [important, other, setSection, fetchSectionPage])

  // Section states mirrored into refs so reloadFirstPage can read the current
  // pagination depth without depending on them (its identity must stay stable
  // for the watcher effect).
  const importantRef = useRef(important)
  importantRef.current = important
  const otherRef = useRef(other)
  otherRef.current = other

  const reloadFirstPage = useCallback(async (section: InboxSection, options: { silent?: boolean } = {}) => {
    const epoch = ++epochsRef.current[section]
    // A silent live reload must refresh the list AT ITS CURRENT DEPTH, not
    // reset it to page 1: replacing a deep-scrolled list with one page
    // shrinks the scroller, which clamps scrollTop — the list visibly lurches
    // upward mid-scroll. (The watcher fires on any inbox_lists/ write —
    // mark-read mirrors, body-height saves — not just new mail.) So walk
    // pages until the previously-loaded depth is re-covered, then swap the
    // array once.
    const prevDepth = options.silent
      ? (section === 'important' ? importantRef.current : otherRef.current).threads.length
      : 0
    if (options.silent) {
      setSection(section, (prev) => ({ ...prev, loadingPage: true }))
    } else {
      setSection(section, () => ({ ...initialSectionState, loadingPage: true }))
    }
    try {
      const threads: GmailThread[] = []
      let nextCursor: string | null = null
      let cursor: string | undefined
      do {
        const limit = Math.min(100, Math.max(PAGE_SIZE, prevDepth - threads.length))
        const result = await fetchSectionPage(section, cursor, limit)
        if (epoch !== epochsRef.current[section]) return
        threads.push(...result.threads)
        nextCursor = result.nextCursor
        cursor = result.nextCursor ?? undefined
      } while (cursor && threads.length < prevDepth)
      setSection(section, () => ({
        threads,
        nextCursor,
        hasReachedEnd: nextCursor === null,
        loadingPage: false,
      }))
    } catch (err) {
      if (epoch !== epochsRef.current[section]) return
      console.warn(`[Gmail] initial page load failed for ${section}:`, err)
      setSection(section, (prev) => ({ ...prev, loadingPage: false }))
    }
  }, [setSection, fetchSectionPage])


  // Initial load — fetch page 1 of BOTH sections. Everything else used to
  // load lazily once Important was exhausted, but that chained on
  // hasReachedEnd, which every silent live reload resets (back to page 1) —
  // under sustained sync writes the chain never fired and the section never
  // appeared at all. Both lists are cheap local reads (mtime-cached file
  // scan), so eager is fine. On first-ever mount we do a non-silent load
  // (shows loading state); on re-mount with persisted state we do a silent
  // reconcile against the cache — necessary because the watcher subscription
  // only runs while mounted, so any cache changes that happened while the
  // panel was unmounted would otherwise stay invisible.
  useEffect(() => {
    const silent = hadPersistedDataOnMount.current
    void reloadFirstPage('important', { silent })
    void reloadFirstPage('other', { silent })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Changing the category filter refetches Everything else from page 1
  // (fetchSectionPage reads the filter from otherCategoryRef). Skipped on
  // mount — the initial-load effect above covers it.
  const otherCategoryMounted = useRef(false)
  useEffect(() => {
    if (!otherCategoryMounted.current) {
      otherCategoryMounted.current = true
      return
    }
    void reloadFirstPage('other')
  }, [otherCategory, reloadFirstPage])

  // Bulk gesture behind the filter pills: archive the whole category at once.
  const archiveCategoryAction = useCallback(async (category: string) => {
    setBulkArchiving(true)
    try {
      const result = await window.ipc.invoke('gmail:archiveCategory', { category })
      if (result.error) {
        toast.error(`Bulk archive failed: ${result.error}`)
      } else {
        analytics.emailCategoryArchived(category)
        const archived = `Archived ${result.archived} thread${result.archived === 1 ? '' : 's'}${result.failed ? ` (${result.failed} failed)` : ''}. They stay searchable in your mailbox.`
        if (result.failed) toast.error(archived)
        else toast.success(archived)
      }
      setOtherCategory(null) // triggers the Everything else reload above
      void reloadFirstPage('important', { silent: true })
    } catch (err) {
      toast.error(`Bulk archive failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBulkArchiving(false)
    }
  }, [reloadFirstPage])

  // Live updates: watcher on inbox_lists/ → silently refresh visible sections
  // when files change. Throttled to at most one reload per ~3s so a burst of
  // backend writes (sync processing many threads sequentially) coalesces into
  // a small number of in-place updates rather than a flicker storm.
  // Suppressed while a thread is open (reading/replying) or the compose-new
  // modal is open; deferred until whichever is open closes. A reload replaces
  // the threads array and re-renders the whole inbox list (and any mounted
  // ThreadDetail iframes) on the main thread — that re-render janks an open
  // composer even though ComposeBox itself is memoized, so we pause it.
  const pendingReloadRef = useRef(false)
  const reloadDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastReloadAtRef = useRef(0)
  const isSelectedRef = useRef<string | null>(null)
  isSelectedRef.current = selectedThreadId
  const composeOpenRef = useRef(false)
  composeOpenRef.current = composeOpen
  const isRefreshingRef = useRef(false)
  isRefreshingRef.current = refreshing

  const RELOAD_THROTTLE_MS = 3000

  const doReload = useCallback(() => {
    if (isRefreshingRef.current) return
    if (isSelectedRef.current !== null || composeOpenRef.current) {
      pendingReloadRef.current = true
      return
    }
    lastReloadAtRef.current = Date.now()
    void reloadFirstPage('important', { silent: true })
    void reloadFirstPage('other', { silent: true })
  }, [reloadFirstPage])

  // Leading-edge throttle:
  // - First event after a quiet period (≥ THROTTLE) → fire immediately.
  // - During an active burst → queue a trailing fire at the next throttle
  //   boundary. Subsequent events while a trailing fire is pending do nothing
  //   (so a continuous stream of writes can't starve the reload).
  const triggerLiveReload = useCallback(() => {
    const sinceLast = Date.now() - lastReloadAtRef.current
    if (sinceLast >= RELOAD_THROTTLE_MS && !reloadDebounceRef.current) {
      doReload()
      return
    }
    if (reloadDebounceRef.current) return
    const wait = Math.max(200, RELOAD_THROTTLE_MS - sinceLast)
    reloadDebounceRef.current = setTimeout(() => {
      reloadDebounceRef.current = null
      doReload()
    }, wait)
  }, [doReload])

  useLayoutEffect(() => {
    reloadInboxRef.current = () => {
      void reloadFirstPage('important', { silent: true })
      void reloadFirstPage('other', { silent: true })
    }
  }, [reloadFirstPage])

  useEffect(() => {
    const cleanup = window.ipc.on('workspace:didChange', (event) => {
      // email_snoozes.json decides which cached threads the inbox shows.
      // The send loop rewrites email_scheduled.json as it sends.
      if (event.type !== 'moved' && event.type !== 'bulkChanged' && event.path === 'email_scheduled.json') void loadScheduled()
      // email_reminders.json changes when a send sets one or a reply settles one.
      if (event.type !== 'moved' && event.type !== 'bulkChanged' && event.path === 'email_reminders.json') void loadReminders()
      // email_outbox.json changes as the drain loop sends, retries or gives up.
      if (event.type !== 'moved' && event.type !== 'bulkChanged' && event.path === 'email_outbox.json') void loadOutbox()
      // email_muted.json: a mute, an unmute, or the sync unmuting mail sent To: the user.
      if (event.type !== 'moved' && event.type !== 'bulkChanged' && event.path === 'email_muted.json') void loadMuted()
      const matches = (p: string) => p.startsWith('inbox_lists/') || p === 'email_snoozes.json' || p === 'email_reminders.json' || p === 'email_muted.json'
      switch (event.type) {
        case 'created':
        case 'changed':
        case 'deleted':
          if (event.path && matches(event.path)) triggerLiveReload()
          break
        case 'moved':
          if ((event.from && matches(event.from)) || (event.to && matches(event.to))) triggerLiveReload()
          break
        case 'bulkChanged':
          if (event.paths?.some(matches)) triggerLiveReload()
          break
      }
    })
    return () => {
      cleanup()
      if (reloadDebounceRef.current) clearTimeout(reloadDebounceRef.current)
    }
  }, [triggerLiveReload, loadScheduled, loadReminders, loadOutbox, loadMuted])

  // When the user closes the open thread or the compose-new modal, if updates
  // arrived while it was open, flush them now.
  useEffect(() => {
    if (selectedThreadId !== null || composeOpen) return
    if (!pendingReloadRef.current) return
    pendingReloadRef.current = false
    lastReloadAtRef.current = Date.now()
    void reloadFirstPage('important', { silent: true })
    void reloadFirstPage('other', { silent: true })
  }, [selectedThreadId, composeOpen, reloadFirstPage])

  // Manual refresh: wake the background sync loop. It updates inbox_lists/,
  // the watcher fires, and triggerLiveReload picks up the changes. The
  // spinner is a UX cue — we stop it shortly after the sync poke.
  const refreshInFlightRef = useRef(false)
  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current) return
    refreshInFlightRef.current = true
    setRefreshing(true)
    setError(null)
    try {
      analytics.emailSyncTriggered()
      await window.ipc.invoke('gmail:triggerSync', {})
    } catch (err) {
      console.warn('[Gmail] triggerSync failed:', err)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      // Leave the spinner on briefly so the user sees feedback; the watcher
      // will refresh the visible state once the sync cycle writes new files.
      setTimeout(() => {
        refreshInFlightRef.current = false
        setRefreshing(false)
      }, 800)
    }
  }, [])

  // Kick off a live refresh on mount only when there's no persisted data —
  // otherwise we'd clobber the snapshot the user already had.
  useEffect(() => {
    if (hadPersistedDataOnMount.current) return
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const filterThreads = useCallback((threads: GmailThread[]) => {
    const normalized = query.trim().toLowerCase()
    const shown = pendingThreadIds.size ? threads.filter((t) => !pendingThreadIds.has(t.threadId)) : threads
    if (!normalized) return shown
    return shown.filter((thread) => {
      const latest = latestMessage(thread)
      return [
        thread.subject,
        latest?.from,
        latest?.to,
        latest?.body,
      ].some(value => (value || '').toLowerCase().includes(normalized))
    })
  }, [query, pendingThreadIds])

  const visibleImportant = useMemo(() => filterThreads(important.threads), [important.threads, filterThreads])
  const visibleOther = useMemo(() => filterThreads(other.threads), [other.threads, filterThreads])
  const visibleDrafts = useMemo(() => filterThreads(drafts), [drafts, filterThreads])
  const visibleSnoozed = useMemo(() => filterThreads(snoozed), [snoozed, filterThreads])
  const visibleMuted = useMemo(() => filterThreads(muted), [muted, filterThreads])
  const visibleReminders = useMemo(() => filterThreads(reminders), [reminders, filterThreads])
  // Instant search (2026-12-18): the loaded inbox, ranked on every keystroke
  // (lib/email-instant-search), with the full-mailbox results for the same
  // query added after them when they arrive.
  const trimmedQuery = query.trim()
  const instantHits = useMemo(
    () => (trimmedQuery ? instantSearch([...important.threads, ...other.threads], trimmedQuery) : []),
    [trimmedQuery, important.threads, other.threads],
  )
  const visibleSearchResults = useMemo(() => {
    const merged = mergeSearchResults(instantHits, searchResultsQuery === trimmedQuery ? searchResults : [])
    return pendingThreadIds.size ? merged.filter((t) => !pendingThreadIds.has(t.threadId)) : merged
  }, [instantHits, searchResults, searchResultsQuery, trimmedQuery, pendingThreadIds])

  // Split "Important" into what still needs the user vs. what they've already
  // answered and are waiting on. Derived per render from the messages — thread
  // state, unlike a label, can't be allowed to go stale.
  const selfEmail = emailConnection?.email ?? null
  // A due follow-up reminder (2026-12-19) is waiting on them by its messages,
  // but it is now asking the user to act, so it leads Needs you.
  const needsYou = useCallback(
    (t: GmailThread) => Boolean(t.reminderDueAt) || !isAwaitingThem(t, selfEmail),
    [selfEmail],
  )
  const visibleNeedsYou = useMemo(() => visibleImportant.filter(needsYou), [visibleImportant, needsYou])
  const visibleWaiting = useMemo(() => visibleImportant.filter((t) => !needsYou(t)), [visibleImportant, needsYou])

  // "Reply ready" spans both loaded sections. The rail count ignores the
  // search box (like the drafts count); the visible list respects it. Both
  // recompute whenever the watcher reloads a section, so a draft appearing,
  // being sent, or vanishing after re-classification updates them in place.
  const replyReadyCount = useMemo(
    () => replyReadyThreads(important.threads, other.threads).length,
    [important.threads, other.threads],
  )
  const visibleReplyReady = useMemo(
    () => replyReadyThreads(visibleImportant, visibleOther),
    [visibleImportant, visibleOther],
  )
  // Row actions (category correction) need each thread's home section.
  const importantThreadIds = useMemo(
    () => new Set(important.threads.map((t) => t.threadId)),
    [important.threads],
  )

  // ── VIP (2026-12-18, Split Inbox / VIP triage) ─────────────────────────────
  const visibleVip = useMemo(
    () => inboxViewRows('vip', { needsYou: visibleNeedsYou, waiting: visibleWaiting, other: visibleOther, isVip: isVipThread }),
    [visibleNeedsYou, visibleWaiting, visibleOther, isVipThread],
  )
  // The rail count: core's unread VIP ids for all of Important, less the ones
  // read, archived or un-VIP'd here since, plus any made VIP here since.
  const vipUnreadCount = useMemo(
    () => liveUnreadCount(vipUnreadIds, [...important.threads, ...other.threads], isVipThread, pendingThreadIds),
    [vipUnreadIds, important.threads, other.threads, isVipThread, pendingThreadIds],
  )
  // Each split tab's badge, the same way across the whole inbox (core splitUnreadIds).
  const tabUnread = useMemo(() => {
    const loaded = [...important.threads, ...other.threads]
    const out: Partial<Record<InboxTab, number>> = { vip: vipUnreadCount }
    for (const split of shownSplits) {
      out[splitView(split.id)] = liveUnreadCount(splitUnreadIds[split.id] ?? [], loaded, (t) => splitOfThread(t) === split.id, pendingThreadIds)
    }
    return out
  }, [important.threads, other.threads, vipUnreadCount, shownSplits, splitUnreadIds, splitOfThread, pendingThreadIds])
  // A split turned off or deleted takes its tab with it: back to All.
  useEffect(() => {
    const id = splitIdOf(inboxFilter)
    if (id && !shownSplits.some((s) => s.id === id)) setInboxFilter('all')
  }, [inboxFilter, shownSplits])
  const activeSplit = useMemo(() => {
    const id = splitIdOf(inboxFilter)
    return id ? shownSplits.find((s) => s.id === id) ?? null : null
  }, [inboxFilter, shownSplits])
  const visibleSplit = useMemo(
    () => (activeSplit ? inboxViewRows(splitView(activeSplit.id), { needsYou: visibleNeedsYou, waiting: visibleWaiting, other: visibleOther, isVip: isVipThread, splitOf: splitOfThread }) : []),
    [activeSplit, visibleNeedsYou, visibleWaiting, visibleOther, isVipThread, splitOfThread],
  )

  // v makes the sender a VIP (or not); Shift+V their whole domain. The lists
  // reload so the thread moves to Important; Undo puts the entry back.
  // `who` (2026-12-20): the contact drawer's person, who may be anyone on the thread.
  const toggleVipAction = useCallback(async (threadId: string, scope: 'sender' | 'domain', who?: string) => {
    const thread = [...important.threads, ...other.threads, ...searchResults, ...snoozed].find((t) => t.threadId === threadId)
    const address = who ?? (thread ? vipCandidate(thread, selfEmail) : '')
    if (!address) {
      toast.error('Could not tell who sent this thread.')
      return
    }
    const list = vips ?? []
    let entry = address
    if (scope === 'domain') {
      const domain = domainOf(address)
      if (isSharedDomain(domain)) {
        toast(`Everyone on @${domain} would be a VIP. Press V to make just ${address} one.`)
        return
      }
      entry = `@${domain}`
    } else if (!list.includes(address)) {
      const via = vipEntryFor(address, list)
      if (via) {
        toast(`${address} is a VIP through ${via}. Press Shift+V to remove the domain.`)
        return
      }
    }
    const makeVip = !list.includes(entry)
    const apply = async (vip: boolean): Promise<boolean> => {
      try {
        const res = await window.ipc.invoke('gmail:setVip', { entry, vip })
        if (!res.ok) {
          toast.error(`Could not update VIPs: ${res.error ?? 'unknown error'}`)
          return false
        }
        setVips(res.entries ?? [])
        void reloadFirstPage('important', { silent: true })
        void reloadFirstPage('other', { silent: true })
        return true
      } catch (err) {
        sayFailed('Could not update VIPs', err)
        return false
      }
    }
    if (!(await apply(makeVip))) return
    toast(makeVip ? `${entry} is a VIP: always important` : `${entry} is no longer a VIP`, {
      id: VIP_TOAST_ID,
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { void apply(!makeVip) } },
    })
  }, [important.threads, other.threads, searchResults, snoozed, selfEmail, vips, reloadFirstPage])

  // ── Batch actions on a pick (2026-12-19, lib/email-selection) ──────────────
  // A toggle key on a mixed pick turns the state on for all (batchTurnsOn),
  // like a tri-state checkbox. The pick stays, so read-then-archive chains.
  const batchMarkReadAction = useCallback((rows: GmailThread[]) => {
    const read = batchTurnsOn(rows.map((t) => t.unread !== true))
    const changing = rows.filter((t) => (t.unread !== true) !== read)
    for (const t of changing) void markThreadReadAction(t.threadId, read)
    toast(`Marked ${conversations(rows.length)} ${read ? 'read' : 'unread'}`)
  }, [markThreadReadAction])

  const batchImportanceAction = useCallback(async (rows: GmailThread[]) => {
    const importantIds = new Set(important.threads.map((t) => t.threadId))
    const makeImportant = batchTurnsOn(rows.map((t) => importantIds.has(t.threadId)))
    const target = makeImportant ? 'important' as const : 'other' as const
    // VIP threads are always important, so marking them not important skips them.
    const changing = rows.filter((t) => importantIds.has(t.threadId) !== makeImportant && (makeImportant || !isVipThread(t)))
    const skippedVip = makeImportant ? 0 : rows.filter((t) => isVipThread(t)).length
    if (changing.length === 0) {
      toast('From VIPs, so always important. Press V to remove the senders.')
      return
    }
    await Promise.all(changing.map((t) => setImportanceAction(t.threadId, target, { quiet: true })))
    const note = skippedVip > 0 ? ` (${skippedVip} from VIPs stay important)` : ''
    toast.success(`Marked ${conversations(changing.length)} ${makeImportant ? 'important' : 'not important'} — noted for future emails.${note}`)
  }, [important.threads, isVipThread, setImportanceAction])

  // v on a pick: every distinct sender becomes a VIP, or, when all already
  // are, each one listed by address stops being one. A sender who is VIP
  // through their domain stays (Shift+V on one of their threads removes it).
  const batchVipAction = useCallback(async (rows: GmailThread[]) => {
    const list = vips ?? []
    const senders = [...new Set(rows.map((t) => vipCandidate(t, selfEmail)).filter(Boolean))]
    if (senders.length === 0) {
      toast.error('Could not tell who sent these threads.')
      return
    }
    const makeVip = batchTurnsOn(senders.map((a) => vipEntryFor(a, list) !== null))
    const entries = makeVip
      ? senders.filter((a) => vipEntryFor(a, list) === null)
      : senders.filter((a) => list.includes(a))
    if (entries.length === 0) {
      toast('These senders are VIPs through their domain. Press Shift+V on one to remove it.')
      return
    }
    const apply = async (vip: boolean): Promise<boolean> => {
      try {
        let latest: string[] | undefined
        for (const entry of entries) {
          const res = await window.ipc.invoke('gmail:setVip', { entry, vip })
          if (!res.ok) {
            toast.error(`Could not update VIPs: ${res.error ?? 'unknown error'}`)
            return false
          }
          latest = res.entries ?? latest
        }
        if (latest) setVips(latest)
        void reloadFirstPage('important', { silent: true })
        void reloadFirstPage('other', { silent: true })
        return true
      } catch (err) {
        sayFailed('Could not update VIPs', err)
        return false
      }
    }
    if (!(await apply(makeVip))) return
    const who = entries.length === 1 ? entries[0] : `${entries.length} senders`
    toast(makeVip ? `${who} ${entries.length === 1 ? 'is a VIP' : 'are VIPs'}: always important` : `${who} ${entries.length === 1 ? 'is' : 'are'} no longer ${entries.length === 1 ? 'a VIP' : 'VIPs'}`, {
      id: VIP_TOAST_ID,
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { void apply(!makeVip) } },
    })
  }, [vips, selfEmail, reloadFirstPage])

  // ── Custom splits (2026-12-19, Custom Split Inboxes) ──────────────────────
  // undefined: closed; null: Manage splits; a draft: create or edit one.
  const [splitsDialog, setSplitsDialog] = useState<SplitDraft | null | undefined>(undefined)
  const [moveTarget, setMoveTarget] = useState<GmailThread | null>(null)
  // The contact drawer's Move (2026-12-20) moves its person, not the thread's sender.
  const [moveAddress, setMoveAddress] = useState<string | null>(null)
  useEffect(() => { if (!moveTarget) setMoveAddress(null) }, [moveTarget])
  const [confirmingSplitArchive, setConfirmingSplitArchive] = useState(false)
  const { confirm: confirmSplitArchive, dialog: splitArchiveDialog } = useConfirm()
  // A split made from `m`'s "New split for…" takes the sender out of the others.
  const newSplitEntryRef = useRef<string | null>(null)

  const writeSplits = useCallback(async (next: EmailSplit[]): Promise<EmailSplit[] | null> => {
    try {
      const res = await window.ipc.invoke('gmail:setSplits', { splits: next })
      if (!res.ok || !res.splits) {
        toast.error(`Could not update splits: ${res.error ?? 'unknown error'}`)
        return null
      }
      setSplits(res.splits)
      return res.splits
    } catch (err) {
      sayFailed('Could not update splits', err)
      return null
    }
  }, [])

  const saveSplitAction = useCallback(async (draft: SplitDraft): Promise<boolean> => {
    const before = splits
    try {
      const res = await window.ipc.invoke('gmail:saveSplit', draft)
      if (!res.ok || !res.splits) {
        toast.error(res.error ?? 'Could not save the split.')
        return false
      }
      setSplits(res.splits)
      const created = draft.id ? null : res.splits.find((s) => !before.some((b) => b.id === s.id))
      const entry = newSplitEntryRef.current
      newSplitEntryRef.current = null
      if (created && entry) {
        const moved = moveSenderToSplit(res.splits, entry, created.id)
        if (moved.splits.some((s, i) => s.filter.senders.length !== res.splits![i].filter.senders.length)) await writeSplits(moved.splits)
      }
      if (created) {
        setInboxFilter(splitView(created.id))
        setView('inbox')
        const place = inboxTabs(activeSplits(res.splits).map((s) => s.id)).indexOf(splitView(created.id)) + 1
        toast(place >= 1 && place <= 9 ? `${created.name} is a split. Press ${place} to come back to it.` : `${created.name} is a split.`)
      }
      return true
    } catch (err) {
      sayFailed('Could not save the split', err)
      return false
    }
  }, [splits, writeSplits])

  const deleteSplitAction = useCallback(async (split: EmailSplit) => {
    const before = splits
    if (!(await writeSplits(splits.filter((s) => s.id !== split.id)))) return
    toast(`Deleted the ${split.name} split`, {
      id: SPLIT_TOAST_ID,
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { void writeSplits(before) } },
    })
  }, [splits, writeSplits])

  const reorderSplitsAction = useCallback((ids: string[]) => {
    const byId = new Map(splits.map((s) => [s.id, s]))
    void writeSplits(ids.map((id, order) => ({ ...byId.get(id)!, order })))
  }, [splits, writeSplits])

  const toggleSplitAction = useCallback((split: EmailSplit, enabled: boolean) => {
    void writeSplits(splits.map((s) => (s.id === split.id ? { ...s, enabled } : s)))
  }, [splits, writeSplits])

  // m: whose mail a move is about (the same sender v makes a VIP), and their
  // domain unless it is one millions share.
  const moveSender = useMemo(() => {
    const address = moveTarget ? (moveAddress ?? vipCandidate(moveTarget, selfEmail)) : ''
    const domain = address && !isSharedDomain(domainOf(address)) ? domainOf(address) : ''
    return { address, domain }
  }, [moveTarget, moveAddress, selfEmail])

  const moveSenderAction = useCallback(async (splitId: string, scope: 'sender' | 'domain') => {
    const entry = scope === 'domain' ? `@${moveSender.domain}` : moveSender.address
    setMoveTarget(null)
    if (!entry || entry === '@') return
    const before = splits
    const { splits: next, shadowedBy } = moveSenderToSplit(splits, entry, splitId)
    if (!(await writeSplits(next))) return
    const name = splits.find((s) => s.id === splitId)?.name ?? 'the split'
    toast(shadowedBy
      ? `${entry} added to ${name}, but ${shadowedBy.name} comes first and still matches their mail.`
      : `${entry} now goes to ${name}`, {
      id: SPLIT_TOAST_ID,
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { void writeSplits(before) } },
    })
  }, [moveSender, splits, writeSplits])

  const newSplitForSender = useCallback((scope: 'sender' | 'domain', from?: GmailThread) => {
    const address = from ? vipCandidate(from, selfEmail) : moveSender.address
    const domain = from ? (address && !isSharedDomain(domainOf(address)) ? domainOf(address) : '') : moveSender.domain
    const entry = scope === 'domain' && domain ? `@${domain}` : address
    setMoveTarget(null)
    if (!entry) return
    newSplitEntryRef.current = entry
    setSplitsDialog({ name: splitNameFor(entry), color: 'chart-1', filter: { senders: [entry], keywords: [], categories: [] } })
  }, [moveSender, selfEmail])

  // Shift+E in a split: archive every thread it claims, across the whole
  // inbox (core works them out), after a confirm; z undoes it like any batch.
  const archiveSplitAction = useCallback(async (split: EmailSplit) => {
    let ids: string[]
    try {
      ids = (await window.ipc.invoke('gmail:getSplitThreadIds', { id: split.id })).threadIds
    } catch (err) {
      sayFailed('Could not list the split', err)
      return
    }
    if (ids.length === 0) {
      toast(`Nothing in ${split.name} to archive.`)
      return
    }
    setConfirmingSplitArchive(true)
    const yes = await confirmSplitArchive({
      title: `Archive all ${conversations(ids.length)} in ${split.name}?`,
      description: 'They leave the inbox. Press Z right after to undo.',
      confirmLabel: 'Archive all',
    })
    setConfirmingSplitArchive(false)
    if (yes) void holdBatchAction(ids, 'archive')
  }, [confirmSplitArchive, holdBatchAction])

  // A row's Shift+click (range from the anchor) or Mod+click (toggle).
  const pickRow = useCallback((thread: GmailThread, mode: 'toggle' | 'range') => {
    const order = visibleListRef.current.map((t) => t.threadId)
    setPickedIds((prev) => (mode === 'range'
      ? pickRange(prev, order, pickAnchorRef.current, thread.threadId)
      : togglePicked(prev, thread.threadId)))
    if (mode === 'toggle' || pickAnchorRef.current === null) pickAnchorRef.current = thread.threadId
    setFocusedThreadId(thread.threadId)
  }, [])
  const clearPicked = useCallback(() => setPickedIds(new Set()), [])

  // ── Keyboard shortcuts (Superhuman-style) ───────────────────────────────────
  // EmailView only mounts while the email tab is open, so these are naturally
  // scoped to that view. Single-letter keys stay inert while typing in any
  // field, while a dialog is up, or while the inline reply composer is open.

  const listMode: 'search' | 'drafts' | 'inbox' = query.trim() ? 'search' : view === 'drafts' ? 'drafts' : 'inbox'
  const anyModalOpen = composeOpen || settingsOpen || Boolean(editingDraft) || Boolean(editingOutbox) || helpOpen || instructionsOpen || snoozeTarget !== null || reminderTarget !== null
    || splitsDialog !== undefined || moveTarget !== null || confirmingSplitArchive

  // Row identity for the focus cursor — must match each row's data-thread-id.
  const rowIdOf = useCallback((thread: GmailThread) => (
    listMode === 'drafts' ? (thread.draftId || thread.threadId) : thread.threadId
  ), [listMode])

  // Flattened, ordered list of the rows currently on screen — the domain of
  // the j/k cursor. Mirrors the render branches below: search results, drafts,
  // or Important followed by Everything else (which only renders once
  // Important is exhausted).
  const visibleList = useMemo<GmailThread[]>(() => {
    if (query.trim()) return visibleSearchResults
    if (view === 'drafts') return visibleDrafts
    if (inboxFilter === 'reply-ready') return visibleReplyReady
    if (inboxFilter === 'snoozed') return visibleSnoozed
    if (inboxFilter === 'reminders') return visibleReminders
    if (inboxFilter === 'muted') return visibleMuted
    // Outbox rows are queued messages, not threads: nothing for j/k to walk.
    if (inboxFilter === 'outbox') return []
    // A split view whose split was deleted or turned off shows nothing rather than everything.
    return inboxViewRows(inboxFilter, { needsYou: visibleNeedsYou, waiting: visibleWaiting, other: visibleOther, isVip: isVipThread, splitOf: splitOfThread })
  }, [query, visibleSearchResults, view, inboxFilter, visibleDrafts, visibleReplyReady, visibleSnoozed, visibleReminders, visibleMuted, visibleNeedsYou, visibleWaiting, visibleOther, isVipThread, splitOfThread])

  // A pick only covers rows on screen: archived, filtered-out or other-view
  // rows drop out of it, and Drafts can't be picked.
  useEffect(() => {
    setPickedIds((prev) => prunePicked(prev, listMode === 'drafts' ? [] : visibleList.map((t) => t.threadId)))
  }, [visibleList, listMode])
  const pickedRows = useMemo(
    () => (pickedIds.size === 0 ? [] : pickedInOrder(pickedIds, visibleList.map((t) => t.threadId))
      .map((id) => visibleList.find((t) => t.threadId === id)!)),
    [pickedIds, visibleList],
  )

  // ── Contact drawer (2026-12-20, 14:00 IST email cycle, Shift+I) ──────────
  // The people on the open thread (else the cursor row), and for the one shown
  // the conversations and files you share: the loaded mail at once, then the
  // full-mailbox search for their address (gmail:search) added when it lands.
  const lastContactThreadRef = useRef<GmailThread | null>(null)
  const contactThread = useMemo(() => {
    if (!contactOpen) return null
    const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
    const focused = focusedThreadId ? visibleList.find((t) => rowIdOf(t) === focusedThreadId) : undefined
    // A history row that opens through search leaves the list for a moment: keep the last one.
    return open ?? focused ?? lastContactThreadRef.current
  }, [contactOpen, selectedThreadId, focusedThreadId, visibleList, rowIdOf])
  useEffect(() => { lastContactThreadRef.current = contactOpen ? contactThread : null }, [contactOpen, contactThread])
  const contactPeople = useMemo(() => (contactThread ? threadContacts(contactThread, selfEmail) : []), [contactThread, selfEmail])
  const contact = contactPeople.find((c) => c.email === contactEmail) ?? contactPeople[0] ?? null
  const contactAddress = contact?.email ?? ''
  // Searches by address, kept for the session so flipping the drawer is instant.
  const contactSearchCache = useRef(new Map<string, GmailThread[]>())
  const [contactRemote, setContactRemote] = useState<{ email: string; threads: GmailThread[] } | null>(null)
  const [contactSearching, setContactSearching] = useState(false)
  useEffect(() => {
    if (!contactAddress) return
    const cached = contactSearchCache.current.get(contactAddress)
    if (cached) {
      setContactRemote({ email: contactAddress, threads: cached })
      setContactSearching(false)
      return
    }
    let live = true
    setContactSearching(true)
    window.ipc.invoke('gmail:search', { query: contactAddress, limit: 100 })
      .then((res) => {
        if (!live) return
        const threads = (res.threads ?? []) as GmailThread[]
        if (!res.error) contactSearchCache.current.set(contactAddress, threads)
        setContactRemote({ email: contactAddress, threads })
      })
      .catch((err) => console.warn('[Gmail] contact history search failed:', err))
      .finally(() => { if (live) setContactSearching(false) })
    return () => { live = false }
  }, [contactAddress])
  const contactThreads = useMemo(() => {
    if (!contactAddress) return []
    const remote = contactRemote?.email === contactAddress ? contactRemote.threads : []
    // The loaded copies last: sync keeps them fresher than the search index.
    const shown = contactHistory([...remote, ...snoozed, ...muted, ...important.threads, ...other.threads], contactAddress)
    return pendingThreadIds.size ? shown.filter((t) => !pendingThreadIds.has(t.threadId)) : shown
  }, [contactAddress, contactRemote, snoozed, muted, important.threads, other.threads, pendingThreadIds])
  const contactSharedFiles = useMemo(() => contactFiles(contactThreads, contactAddress), [contactThreads, contactAddress])
  // A conversation not on screen opens through a search for the person, primed
  // with what the drawer already found so it shows at once.
  const showContactMail = useCallback((thread?: GmailThread) => {
    if (!contactAddress) return
    if (thread && visibleListRef.current.some((t) => t.threadId === thread.threadId)) {
      openThread(thread)
      return
    }
    setView('inbox')
    setQuery(contactAddress)
    setSearchResults(contactThreads)
    setSearchResultsQuery(contactAddress)
    if (thread) openThread(thread)
  }, [contactAddress, contactThreads, openThread])
  const contactDrawer = contactOpen && contact && contactThread ? (
    <ContactDrawer
      contact={contact}
      others={contactPeople.filter((c) => c.email !== contact.email)}
      vipEntry={vipEntryFor(contact.email, vips ?? [])}
      history={contactThreads}
      searching={contactSearching}
      files={contactSharedFiles}
      currentThreadId={selectedThreadId}
      avatarColor={avatarColor(contact.email)}
      onSelectContact={setContactEmail}
      onClose={() => setContactOpen(false)}
      onCopy={() => {
        navigator.clipboard.writeText(contact.email)
          .then(() => toast(`Copied ${contact.email}`))
          .catch((err) => sayFailed('Could not copy the address', err))
      }}
      onToggleVip={(scope) => void toggleVipAction(contactThread.threadId, scope, contact.email)}
      onMove={() => { setMoveAddress(contact.email); setMoveTarget(contactThread) }}
      onCompose={() => {
        setComposeTo([contact.name && contact.name !== contact.email ? `${contact.name} <${contact.email}>` : contact.email])
        setComposeOpen(true)
      }}
      onOpenThread={showContactMail}
      onSearchAll={() => showContactMail()}
      onOpenFile={(file: ContactFile) => { void openAttachmentExternally(file.attachment) }}
    />
  ) : null

  useLayoutEffect(() => {
    visibleListRef.current = visibleList
    selectedThreadIdRef.current = selectedThreadId
    snoozedRef.current = snoozed
  }, [visibleList, selectedThreadId, snoozed])

  // Warm the threads the reader is likely to open next (lib/email-prefetch).
  // Debounced so holding j through the list mounts only where it stops; the
  // set is pruned to the rows still listed, so sync and triage drop theirs.
  useEffect(() => {
    if (listMode === 'drafts') return
    const present = new Set(visibleList.map((t) => t.threadId))
    setWarmThreadIds((prev) => pruneLru(prev, present))
    const timer = setTimeout(() => {
      // Picked rows steer warming to where the batch lands (lib/email-prefetch).
      const targets = prefetchTargets(visibleList, focusedThreadId, selectedThreadId, pickedIds)
      setWarmThreadIds((prev) => touchLru(prev, targets, MAX_WARM_THREADS))
    }, WARM_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [visibleList, focusedThreadId, selectedThreadId, listMode, pickedIds])

  // The Snoozed list loads on open and whenever the view is chosen. A timer
  // set for the soonest wake reloads the inbox then, so a woken thread shows
  // up on top without waiting for the next sync.
  useEffect(() => { void loadSnoozed() }, [loadSnoozed])
  useEffect(() => { if (inboxFilter === 'snoozed') void loadSnoozed() }, [inboxFilter, loadSnoozed])
  // Reminders the same way: a due one comes back on top when its time comes.
  useEffect(() => { void loadReminders() }, [loadReminders])
  useEffect(() => { if (inboxFilter === 'reminders') void loadReminders() }, [inboxFilter, loadReminders])
  useEffect(() => { if (inboxFilter === 'muted') void loadMuted() }, [inboxFilter, loadMuted])
  const nextWakeMs = useMemo(() => {
    const times = [
      ...snoozed.map((t) => Date.parse(t.snoozedUntil ?? '')),
      ...reminders.map((t) => Date.parse(t.reminderAt ?? '')),
    ].filter(Number.isFinite)
    return times.length ? Math.min(...times) : null
  }, [snoozed, reminders])
  useEffect(() => {
    if (nextWakeMs === null) return
    // setTimeout overflows past ~24.8 days; check back at most daily.
    const delay = Math.min(Math.max(0, nextWakeMs - Date.now()) + 500, 24 * 60 * 60 * 1000)
    const timer = window.setTimeout(() => {
      void loadSnoozed()
      void loadReminders()
      triggerLiveReload()
    }, delay)
    return () => window.clearTimeout(timer)
  }, [nextWakeMs, loadSnoozed, loadReminders, triggerLiveReload])

  // Narrowing to a different rail subset re-anchors the j/k cursor at the top
  // (same posture as switching between inbox / search / drafts). Skipped on
  // mount so a deep-linked thread's focus isn't clobbered.
  const inboxFilterMounted = useRef(false)
  useEffect(() => {
    if (!inboxFilterMounted.current) {
      inboxFilterMounted.current = true
      return
    }
    lastFocusedIndexRef.current = 0
    setFocusedThreadId(null)
  }, [inboxFilter])

  // Keep the cursor valid as the list changes: switching between inbox,
  // search, and drafts resets it; if the focused row vanished (archived,
  // trashed, or replaced by a live reload), re-anchor to the same position.
  useEffect(() => {
    if (listModeRef.current !== listMode) {
      const isFirstRun = listModeRef.current === null
      listModeRef.current = listMode
      if (!isFirstRun) {
        lastFocusedIndexRef.current = 0
        setFocusedThreadId(null)
        return
      }
    }
    if (!focusedThreadId || visibleList.length === 0) return
    const idx = visibleList.findIndex((t) => rowIdOf(t) === focusedThreadId)
    if (idx >= 0) {
      lastFocusedIndexRef.current = idx
      return
    }
    const fallback = visibleList[Math.min(lastFocusedIndexRef.current, visibleList.length - 1)]
    setFocusedThreadId(fallback ? rowIdOf(fallback) : null)
  }, [visibleList, focusedThreadId, listMode, rowIdOf])

  // ── Smooth list scrolling ──────────────────────────────────────────────────
  // Short ease-out scroll instead of native behavior:'smooth' — it finishes in
  // ~140ms and retargets cleanly under key-repeat, where the native animation
  // lags behind and rubber-bands.
  const scrollAnimRef = useRef<number | null>(null)
  const smoothScrollTo = useCallback((container: HTMLElement, top: number) => {
    if (scrollAnimRef.current !== null) window.cancelAnimationFrame(scrollAnimRef.current)
    const from = container.scrollTop
    const max = container.scrollHeight - container.clientHeight
    const target = Math.min(Math.max(top, 0), max)
    const delta = target - from
    if (delta === 0) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      container.scrollTop = target
      return
    }
    const start = performance.now()
    const duration = 140
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - (1 - t) ** 3
      container.scrollTop = from + delta * eased
      scrollAnimRef.current = t < 1 ? window.requestAnimationFrame(step) : null
    }
    scrollAnimRef.current = window.requestAnimationFrame(step)
  }, [])

  useEffect(() => () => {
    if (scrollAnimRef.current !== null) window.cancelAnimationFrame(scrollAnimRef.current)
  }, [])

  const rowElementFor = useCallback((rowId: string) => {
    const el = rootRef.current?.querySelector(`[data-thread-id="${CSS.escape(rowId)}"]`)
    return el instanceof HTMLElement ? el : null
  }, [])

  // Keep the focused row on screen during keyboard navigation — "nearest"
  // semantics with the animated scroll, minding the sticky section header.
  useEffect(() => {
    if (!focusedThreadId) return
    const row = rowElementFor(focusedThreadId)
    const list = row ? listScrollerFor(row) : null
    if (!row || !list) return
    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const topEdge = listRect.top + LIST_STICKY_HEADER_PX
    if (rowRect.top < topEdge) {
      smoothScrollTo(list, list.scrollTop + rowRect.top - topEdge)
    } else if (rowRect.bottom > listRect.bottom) {
      smoothScrollTo(list, list.scrollTop + rowRect.bottom - listRect.bottom)
    }
  }, [focusedThreadId, rowElementFor, smoothScrollTo])

  // Opening a thread glides its row to the top of the list so the expanded
  // conversation gets the full viewport. Runs after the focus effect above and
  // cancels its animation via the shared ref, so on open this scroll wins.
  useEffect(() => {
    if (!selectedThreadId) return
    const row = rowElementFor(selectedThreadId)
    const list = row ? listScrollerFor(row) : null
    if (!row || !list) return
    const rowTop = list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top
    smoothScrollTo(list, rowTop - LIST_STICKY_HEADER_PX)
  }, [selectedThreadId, rowElementFor, smoothScrollTo])

  // While the list is scrolling, flag the shell so CSS turns off row pointer
  // events (see .gmail-shell[data-scrolling]) — otherwise every row passing
  // under the cursor restyles for :hover and schedules a prefetch timer,
  // stealing frame time. The attribute is toggled straight on the DOM node so
  // scrolling itself never causes a React render.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let timer: number | null = null
    const onScroll = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element) || !target.classList.contains('gmail-list')) return
      if (timer === null) root.setAttribute('data-scrolling', '')
      else window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        root.removeAttribute('data-scrolling')
      }, 150)
    }
    // Capture phase: scroll events don't bubble, so listen above the scroller.
    root.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      root.removeEventListener('scroll', onScroll, { capture: true })
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return
      const inEditable = isEditableTarget(e.target)
      // Mod+Shift+R (2026-12-19): remind me about the open thread or the
      // cursor row. Composers take it first for their own Remind button.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'r') {
        if (inEditable || anyModalOpen || activeThreadComposing || listMode === 'drafts') return
        const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
        const focused = focusedThreadId ? visibleList.find((t) => rowIdOf(t) === focusedThreadId) : undefined
        const target = open ?? focused
        if (!target) return
        e.preventDefault()
        openReminderPicker(target)
        return
      }
      // Mod+A picks every row on screen (lib/email-selection); in a field it
      // stays select-all text.
      if ((isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        if (isEditableTarget(e.target) || anyModalOpen || activeThreadComposing || listMode === 'drafts' || visibleList.length === 0) return
        e.preventDefault()
        setPickedIds(new Set(visibleList.map((t) => t.threadId)))
        return
      }
      // All other list keys are unmodified. Shift is allowed through because "#" and
      // "?" need it; shifted letters produce uppercase e.key and match nothing.
      if (e.ctrlKey || e.metaKey || e.altKey) return

      if (e.key === 'Escape') {
        // The search input, recipient fields, and composers own their Escape;
        // this level only closes the open thread or clears the search.
        if (inEditable || anyModalOpen || activeThreadComposing) return
        // A pick clears first, then the open thread closes, then the search.
        if (pickedIds.size > 0) {
          e.preventDefault()
          setPickedIds(new Set())
          return
        }
        if (contactOpen) {
          e.preventDefault()
          setContactOpen(false)
          return
        }
        if (selectedThreadId) {
          e.preventDefault()
          setSelectedThreadId(null)
          return
        }
        if (query.trim()) {
          e.preventDefault()
          setQuery('')
        }
        return
      }

      if (inEditable || anyModalOpen || activeThreadComposing) return

      // Two-key "go to" sequences: g then i (inbox) / g then d (drafts).
      if (gPendingRef.current && Date.now() - gPendingRef.current < 1000) {
        gPendingRef.current = 0
        // g s (2026-12-18) joins g i and g d. Each goes through the rail's
        // own selection, so g i also leaves a Snoozed or category filter.
        const goTo = { i: 'all', d: 'drafts', s: 'snoozed', v: 'vip', r: 'reminders', o: 'outbox', m: 'muted' } as const
        if (e.key in goTo) {
          e.preventDefault()
          setQuery('')
          selectRail({ kind: goTo[e.key as keyof typeof goTo] })
          return
        }
        // Any other key cancels the sequence and is handled normally below.
      }
      if (e.key === 'g') {
        gPendingRef.current = Date.now()
        return
      }

      // Shift+O (2026-12-19): retry every queued send now, from any view.
      if (e.key === 'O') {
        if (outboxRef.current.length === 0) return
        e.preventDefault()
        void retryAllOutbox()
        toast('Retrying queued sends.')
        return
      }

      // Tab / Shift+Tab walk the split inbox: VIP → Important → Everything
      // else → All (lib/email-views). Only while focus is on the list (no
      // field, nothing else focused), so Tab still moves focus everywhere else.
      // Custom splits (2026-12-19) join the cycle after VIP (lib/email-views inboxTabs).
      // 1–9 pick a tab by its place in the bar, under the same rule: only
      // while focus is on the list, so digits typed anywhere else stay digits.
      const isDigit = /^[1-9]$/.test(e.key)
      if (e.key === 'Tab' || isDigit) {
        const target = e.target
        const onList = target === document.body || (target instanceof Element && target.closest('.gmail-row-shell'))
        if (!onList || listMode === 'search') return
        const tab = isDigit ? tabs[Number(e.key) - 1] : cycleInboxView(listMode === 'drafts' ? 'drafts' : inboxFilter, e.shiftKey ? -1 : 1, tabs)
        if (!tab) return
        e.preventDefault()
        if (target instanceof HTMLElement && target !== document.body) target.blur()
        const splitId = splitIdOf(tab)
        selectRail(splitId ? { kind: 'split', id: splitId } : { kind: tab as Exclude<InboxTab, `split:${string}`> })
        return
      }

      // Shift+E: archive everything in the split on screen, after a confirm.
      if (e.key === 'E') {
        if (!activeSplit || listMode !== 'inbox') return
        e.preventDefault()
        void archiveSplitAction(activeSplit)
        return
      }

      const focusedIndex = focusedThreadId
        ? visibleList.findIndex((t) => rowIdOf(t) === focusedThreadId)
        : -1

      const moveFocus = (delta: number) => {
        if (visibleList.length === 0) return
        e.preventDefault() // stop arrow keys from also scrolling the list
        const next = visibleList[Math.min(Math.max(focusedIndex + delta, 0), visibleList.length - 1)]
        if (next) setFocusedThreadId(rowIdOf(next))
      }

      // ── Multi-select (2026-12-19) ──
      if (listMode !== 'drafts') {
        const order = visibleList.map((t) => t.threadId)
        if (e.key === 'x') {
          if (order.length === 0) return
          e.preventDefault()
          const id = focusedIndex >= 0 ? order[focusedIndex] : order[0]
          setFocusedThreadId(id)
          setPickedIds((prev) => togglePicked(prev, id))
          pickAnchorRef.current = id
          return
        }
        const extend = e.key === 'J' || (e.shiftKey && e.key === 'ArrowDown') ? 1
          : e.key === 'K' || (e.shiftKey && e.key === 'ArrowUp') ? -1
          : 0
        if (extend !== 0) {
          if (order.length === 0) return
          e.preventDefault()
          const cursor = focusedIndex >= 0 ? order[focusedIndex] : null
          const result = extendPick(pickedIds, order, cursor, extend)
          setPickedIds(result.picked)
          if (result.cursor) setFocusedThreadId(result.cursor)
          if (pickAnchorRef.current === null || !pickedIds.has(pickAnchorRef.current)) pickAnchorRef.current = cursor ?? result.cursor
          return
        }
        // With rows picked, the triage keys act on all of them.
        if (pickedRows.length > 0 && ['e', '#', 'h', 'u', 'i', 'v', 'V', 'M', 'U'].includes(e.key)) {
          e.preventDefault()
          const ids = pickedRows.map((t) => t.threadId)
          if (e.key === 'e') void holdBatchAction(ids, 'archive')
          else if (e.key === '#') void holdBatchAction(ids, 'trash')
          else if (e.key === 'h') setSnoozeTarget({ threadId: ids[0], threadIds: ids })
          else if (e.key === 'u') batchMarkReadAction(pickedRows)
          else if (e.key === 'i') void batchImportanceAction(pickedRows)
          else if (e.key === 'v') void batchVipAction(pickedRows)
          // All picked rows muted (the Muted view): Shift+M unmutes them all.
          else if (e.key === 'M') void (ids.every((id) => mutedIdsRef.current.has(id)) ? unmuteThreadsAction(ids) : holdBatchAction(ids, 'mute'))
          else if (e.key === 'U') toast('Shift+U unsubscribes one conversation at a time. Press Esc, then Shift+U on one thread.')
          else toast('Shift+V works on one sender’s domain at a time. Press Esc, then Shift+V on one thread.')
          return
        }
      }

      switch (e.key) {
        case 'j':
        case 'ArrowDown':
          moveFocus(1)
          return
        case 'k':
        case 'ArrowUp':
          moveFocus(-1)
          return
        case 'Enter':
        case 'o': {
          const focused = focusedIndex >= 0 ? visibleList[focusedIndex] : undefined
          if (!focused) return
          e.preventDefault()
          if (listMode === 'drafts') openDraft(focused)
          else toggleThread(focused)
          return
        }
        // n was a second key for this until 2026-12-19; inside a thread it now
        // steps to the next message (lib/email-reading), as in Superhuman.
        case 'c':
          e.preventDefault()
          setComposeOpen(true)
          return
        case '/':
          e.preventDefault()
          searchInputRef.current?.focus()
          return
        case '?':
          e.preventDefault()
          setHelpOpen(true)
          return
        case 'z':
          if (undoLastThreadAction()) e.preventDefault()
          return
        case 'h': {
          if (listMode === 'drafts') return
          // The open thread, when this list shows it; otherwise the cursor.
          const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
          const target = open ?? (focusedIndex >= 0 ? visibleList[focusedIndex] : undefined)
          if (!target) return
          e.preventDefault()
          openSnoozePicker(target.threadId)
          return
        }
        case 'm': {
          // Move the sender to a split (2026-12-19): the open thread, else the cursor.
          if (listMode === 'drafts') return
          const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
          const target = open ?? (focusedIndex >= 0 ? visibleList[focusedIndex] : undefined)
          if (!target || !vipCandidate(target, selfEmail)) return
          e.preventDefault()
          setMoveTarget(target)
          return
        }
        case 'U':
        case 'M': {
          // Unsubscribe / mute (2026-12-20): the open thread, else the cursor.
          if (listMode === 'drafts') return
          const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
          const target = open ?? (focusedIndex >= 0 ? visibleList[focusedIndex] : undefined)
          if (!target) return
          e.preventDefault()
          if (e.key === 'U') void unsubscribeAction(target)
          else void toggleMuteAction(target.threadId)
          return
        }
        case 'I': {
          // The contact drawer (2026-12-20): the open thread's people, else the cursor row's.
          if (listMode === 'drafts') return
          if (!contactOpen) {
            const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
            if (!open && focusedIndex < 0) return
            setContactEmail(null)
          }
          e.preventDefault()
          setContactOpen((v) => !v)
          return
        }
        case 'v':
        case 'V': {
          if (listMode === 'drafts') return
          const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
          const target = open ?? (focusedIndex >= 0 ? visibleList[focusedIndex] : undefined)
          if (!target) return
          e.preventDefault()
          void toggleVipAction(target.threadId, e.key === 'V' ? 'domain' : 'sender')
          return
        }
        case 'e':
        case '#':
        case 'u':
        case 'i': {
          if (listMode === 'drafts') return // drafts have no archive/trash/read state
          // The open thread takes precedence over the cursor.
          const targetId = selectedThreadId ?? (focusedIndex >= 0 ? visibleList[focusedIndex]?.threadId : undefined)
          const target = targetId ? visibleList.find((t) => t.threadId === targetId) : undefined
          if (!target) return
          e.preventDefault()
          if (e.key === 'u') void markThreadReadAction(target.threadId, target.unread === true)
          else if (e.key === 'e') void archiveThreadAction(target.threadId)
          else if (e.key === 'i') {
            const isImportant = important.threads.some((t) => t.threadId === target.threadId)
            void setImportanceAction(target.threadId, isImportant ? 'other' : 'important')
          }
          else void trashThreadAction(target.threadId)
          return
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [
    visibleList, focusedThreadId, selectedThreadId, query, listMode, anyModalOpen,
    activeThreadComposing, rowIdOf, toggleThread, markThreadReadAction,
    archiveThreadAction, trashThreadAction, setImportanceAction, important.threads,
    undoLastThreadAction, openSnoozePicker, selectRail, openDraft, toggleVipAction, inboxFilter, openReminderPicker,
    pickedIds, pickedRows, holdBatchAction, batchMarkReadAction, batchImportanceAction, batchVipAction,
    tabs, activeSplit, archiveSplitAction, selfEmail, unsubscribeAction, toggleMuteAction, unmuteThreadsAction,
    contactOpen,
  ])

  // ── Command palette (Mod+K) ─────────────────────────────────────────────────
  // Mod+K is the app's search palette everywhere else; while the email view is
  // on screen it opens the email commands instead, as Spaces claims it for its
  // search bar (capture phase, before App.tsx's binding). The app's search is
  // one of the commands. Hidden email views (KeepAliveSection) run no effects,
  // so this only listens while email is showing.
  const [paletteCommands, setPaletteCommands] = useState<EmailCommand[] | null>(null)
  const [paletteReturnFocus, setPaletteReturnFocus] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e, 'search')) return
      if (snoozeTarget || reminderTarget || helpOpen || settingsOpen || instructionsOpen) return
      e.preventDefault()
      e.stopPropagation()
      if (paletteCommands) {
        setPaletteCommands(null)
        return
      }
      const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
      const focused = focusedThreadId ? visibleList.find((t) => rowIdOf(t) === focusedThreadId) : undefined
      const target = open ?? focused
      setPaletteReturnFocus(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null)
      setPaletteCommands(emailCommands({
        hasTarget: Boolean(target),
        targetImportant: Boolean(target && important.threads.some((t) => t.threadId === target.threadId)),
        targetUnread: target?.unread === true,
        targetVip: Boolean(target && (vips ?? []).includes(vipCandidate(target, selfEmail))),
        targetVipDomain: Boolean(target && (vips ?? []).includes(`@${domainOf(vipCandidate(target, selfEmail))}`)),
        targetUnsubscribe: Boolean(target && threadUnsubscribeTarget(target.messages)),
        targetMuted: Boolean(target && mutedIds.has(target.threadId)),
        threadOpen: Boolean(open),
        threadMessages: open?.messages.length ?? 0,
        threadAttachments: open ? threadAttachments(open.messages).length : 0,
        inComposer: activeThreadComposing || composeOpen || Boolean(editingDraft) || Boolean(editingOutbox),
        outboxCount: outbox.length,
        inDrafts: listMode === 'drafts',
        canUndo: pendingActions.size > 0,
        targetReminder: !target ? 'none' : target.reminderDueAt ? 'due'
          : (target.reminderAt || reminders.some((t) => t.threadId === target.threadId)) ? 'waiting' : 'none',
        picked: pickedRows.length,
        listRows: visibleList.length,
        targetPicked: Boolean(target && pickedIds.has(target.threadId)),
        tabs: tabs.map((tab) => {
          const id = splitIdOf(tab)
          return id ? shownSplits.find((s) => s.id === id)?.name ?? tab : CYCLED_VIEW_NAMES[tab as keyof typeof CYCLED_VIEW_NAMES]
        }),
        activeSplit: listMode === 'inbox' ? activeSplit?.name : undefined,
        targetDomain: (() => {
          const address = target ? vipCandidate(target, selfEmail) : ''
          return address && !isSharedDomain(domainOf(address)) ? domainOf(address) : ''
        })(),
        searchQuery: query.trim() || undefined,
        contactOpen,
      }, isMac))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [
    paletteCommands, snoozeTarget, reminderTarget, helpOpen, settingsOpen, instructionsOpen, selectedThreadId, focusedThreadId,
    visibleList, rowIdOf, important.threads, activeThreadComposing, composeOpen, editingDraft, editingOutbox, listMode, pendingActions,
    vips, selfEmail, reminders, pickedRows, pickedIds, outbox.length, retryAllOutbox,
    tabs, shownSplits, activeSplit, query, mutedIds, contactOpen,
  ])

  // The split commands that open a dialog rather than replay a key (lib/email-commands).
  const runSplitAction = useCallback((action: EmailSplitAction) => {
    if (action === 'manage-splits') {
      setSplitsDialog(null)
      return
    }
    if (action === 'new-split-search') {
      const q = query.trim()
      if (!q) return
      // A search for an address or @domain becomes a sender rule; anything else, words.
      const asSender = /^@?[^\s@]+(@[^\s@]+)?\.[a-z]{2,}$/i.test(q) && (q.startsWith('@') || q.includes('@'))
      setSplitsDialog({
        name: q.slice(0, 40), color: 'chart-1',
        filter: { senders: asSender ? [q.toLowerCase()] : [], keywords: asSender ? [] : [q], categories: [] },
      })
      return
    }
    const open = selectedThreadId ? visibleList.find((t) => t.threadId === selectedThreadId) : undefined
    const focused = focusedThreadId ? visibleList.find((t) => rowIdOf(t) === focusedThreadId) : undefined
    const target = open ?? focused
    if (target) newSplitForSender('domain', target)
  }, [query, selectedThreadId, focusedThreadId, visibleList, rowIdOf, newSplitForSender])
  const runSplitActionRef = useRef(runSplitAction)
  useLayoutEffect(() => { runSplitActionRef.current = runSplitAction }, [runSplitAction])

  const runCommand = useCallback((command: EmailCommand) => {
    setPaletteCommands(null)
    // Focus goes back only for the composer's commands; a list command leaves
    // the field it came from, so the list keys are live after it.
    if (!('keys' in command.run) || command.run.in !== 'composer') setPaletteReturnFocus(null)
    // After the palette has closed and handed focus back, so the keys land
    // where they would have had the user pressed them.
    window.setTimeout(() => {
      if ('appSearch' in command.run) {
        onOpenAppSearch?.()
        return
      }
      if ('splitAction' in command.run) {
        runSplitActionRef.current(command.run.splitAction)
        return
      }
      let target: EventTarget = document.body
      if (command.run.in === 'composer') {
        const active = document.activeElement
        target = active instanceof HTMLElement && active.closest('.gmail-compose-inline, [role=dialog]')
          ? active
          : document.querySelector('.compose-content') ?? document.body
      } else if (document.activeElement instanceof HTMLElement && isEditableTarget(document.activeElement)) {
        // A list key from the search field: leave the field, as Escape would.
        document.activeElement.blur()
      }
      for (const event of keyEvents(command.run.keys, isMac)) target.dispatchEvent(event)
    }, 0)
  }, [onOpenAppSearch])

  const hasAny = important.threads.length > 0 || other.threads.length > 0
  const initialLoading = !hasAny && refreshing
  const needsEmailConnect = emailConnection?.connected === false
  const needsEmailReconnect = emailConnection?.connected === true && !emailConnection.hasRequiredScope

  const closeThread = useCallback(() => setSelectedThreadId(null), [])

  // From the search field (2026-12-18): ↓ steps into the results so j/k take
  // over, Enter opens the top result, and Escape clears the search and leaves
  // the field, back to the inbox with the list keys live.
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
      event.currentTarget.blur()
      return
    }
    if (!trimmedQuery || visibleList.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.blur()
      const first = visibleList[0]
      setFocusedThreadId(rowIdOf(first))
      if (event.key === 'Enter') openThread(first)
    }
  }

  // A stable handle for the memoized rows: toggleVipAction changes with every
  // list reload, and passing it straight down would re-render every row.
  const toggleVipActionRef = useRef(toggleVipAction)
  useLayoutEffect(() => { toggleVipActionRef.current = toggleVipAction }, [toggleVipAction])
  // m from the context menu: the row's thread, from whichever list holds it.
  const openMoveToSplitRef = useRef<(threadId: string) => void>(() => {})
  useLayoutEffect(() => {
    openMoveToSplitRef.current = (threadId: string) => {
      const thread = visibleList.find((t) => t.threadId === threadId)
      if (thread && vipCandidate(thread, selfEmail)) setMoveTarget(thread)
    }
  }, [visibleList, selfEmail])
  const moveToSplitStable = useCallback((threadId: string) => openMoveToSplitRef.current(threadId), [])
  const toggleVipActionStable = useCallback((threadId: string, scope: 'sender' | 'domain') => {
    void toggleVipActionRef.current(threadId, scope)
  }, [])
  const unsubscribeActionRef = useRef(unsubscribeAction)
  const toggleMuteActionRef = useRef(toggleMuteAction)
  useLayoutEffect(() => {
    unsubscribeActionRef.current = unsubscribeAction
    toggleMuteActionRef.current = toggleMuteAction
  }, [unsubscribeAction, toggleMuteAction])
  const unsubscribeStable = useCallback((thread: GmailThread) => { void unsubscribeActionRef.current(thread) }, [])
  const toggleMuteStable = useCallback((threadId: string) => { void toggleMuteActionRef.current(threadId) }, [])

  const renderRow = (
    thread: GmailThread,
    section: 'important' | 'other' | null = null,
    chip: string | null = null,
    chipWaiting: boolean = false,
  ) => {
    const isMounted = openedThreadIds.includes(thread.threadId) || warmThreadIds.includes(thread.threadId)
    // A thread back from snooze or a due reminder says so, unless the row has its own chip.
    const shownChip = chip ?? (thread.reminderDueAt ? 'Follow up' : thread.snoozeWokeAt ? 'Snoozed' : null)
    const vipAddress = vipCandidate(thread, selfEmail)
    const vipDomain = vipAddress && !isSharedDomain(domainOf(vipAddress)) ? domainOf(vipAddress) : ''
    return (
      <ThreadRow
        key={thread.threadId}
        thread={thread}
        isSelected={thread.threadId === selectedThreadId}
        isFocused={thread.threadId === focusedThreadId}
        isPicked={pickedIds.has(thread.threadId)}
        onPick={pickRow}
        isMounted={isMounted}
        isLeaving={leavingThreadIds.has(thread.threadId)}
        keysDisabled={isMounted && anyModalOpen}
        section={section}
        chip={shownChip}
        chipWaiting={chipWaiting || (chip === null && Boolean(thread.snoozeWokeAt || thread.reminderDueAt))}
        isVip={isVipThread(thread)}
        vipSenderOn={Boolean(vipAddress && vips?.includes(vipAddress))}
        vipDomain={vipDomain}
        vipDomainOn={Boolean(vipDomain && vips?.includes(`@${vipDomain}`))}
        onToggleVip={toggleVipActionStable}
        onMoveToSplit={moveToSplitStable}
        onSetCategory={section ? setCategoryAction : undefined}
        labels={emailLabels}
        onToggle={toggleThread}
        onMarkRead={markThreadReadAction}
        onArchive={archiveThreadAction}
        onTrash={trashThreadAction}
        onSnooze={openSnoozePicker}
        onSetImportance={setImportanceAction}
        onHoverIn={scheduleHoverPrefetch}
        onHoverOut={cancelHoverPrefetch}
        onCloseThread={closeThread}
        onComposingChange={setActiveThreadComposing}
        onOpenNote={onOpenNote}
        onReminder={onReminderStable}
        muted={mutedIds.has(thread.threadId)}
        onUnsubscribe={unsubscribeStable}
        onToggleMute={toggleMuteStable}
      />
    )
  }

  const renderDraftRow = (thread: GmailThread) => {
    const stop = (e: React.MouseEvent | React.KeyboardEvent) => { e.stopPropagation() }
    const recipient = thread.to ? extractName(thread.to) : 'No recipient'
    const rowId = thread.draftId || thread.threadId
    const isFocused = rowId === focusedThreadId
    const isLeaving = leavingThreadIds.has(rowId)
    const pendingSend = thread.draftId ? scheduledByDraft.get(thread.draftId) : undefined
    return (
      <div key={rowId} className={cn('gmail-row-group', 'gmail-row-group-cv', isLeaving && 'gmail-row-group-leaving')}>
        <div className="gmail-row-shell" data-thread-id={rowId}>
          {/* Exception (kit/button): the inbox row, whose grid and j/k cursor ring are one design in App.css (.gmail-row). */}
          <Pressable
            className={cn('gmail-row', isFocused && 'gmail-row-focused')}
            onClick={() => openDraft(thread)}
          >
            <span className="gmail-row-dot" aria-hidden />
            <span className="gmail-row-sender">To: {recipient}</span>
            <span className="gmail-row-content">
              <strong>{thread.subject || '(No subject)'}</strong>
              <span>{snippet(thread.gmail_draft || thread.latest_email)}</span>
              {pendingSend && (
                <span className={cn('gmail-row-chip', pendingSend.status === 'failed' ? 'gmail-row-chip-waiting' : 'gmail-row-chip-ready')} title={pendingSend.error}>
                  {pendingSend.status === 'failed' ? 'Not sent' : `Scheduled · ${formatSnoozeTime(new Date(pendingSend.sendAt), new Date())}`}
                </span>
              )}
            </span>
            <span className="gmail-row-date">{formatInboxTime(thread.date)}</span>
          </Pressable>
          <div className="gmail-row-actions" onMouseDown={stop} onClick={stop}>
            {pendingSend?.status === 'failed' && (
              <IconButton tooltip={`Retry sending${pendingSend.error ? ` (${pendingSend.error})` : ''}`} label="Retry sending" onClick={(e) => { stop(e); void retryScheduledAction(pendingSend.id) }}>
                <Send size={15} />
              </IconButton>
            )}
            {pendingSend && (
              <IconButton tooltip="Cancel schedule (keeps the draft)" label="Cancel schedule" onClick={(e) => { stop(e); void cancelScheduledAction(pendingSend.id) }}>
                <Clock size={15} />
              </IconButton>
            )}
            <IconButton
              variant="destructive-ghost"
              tooltip="Delete draft"
              label="Delete draft"
              onClick={(e) => { stop(e); void deleteDraftAction(thread) }}
            >
              <Trash2 size={15} />
            </IconButton>
          </div>
        </div>
      </div>
    )
  }

  return (
    <OutboxContext.Provider value={outboxActions}>
    <div className="gmail-shell" ref={rootRef}>
      <EmailRail
        view={view}
        inboxFilter={inboxFilter}
        otherCategory={otherCategory}
        categoryCounts={categoryCounts}
        labels={emailLabels}
        draftCount={drafts.length}
        replyReadyCount={replyReadyCount}
        vipUnreadCount={vipUnreadCount}
        snoozedCount={snoozed.length}
        reminderCount={reminders.length}
        mutedCount={muted.length}
        outboxCount={outbox.length}
        open={railOpen}
        onTogglePin={toggleRail}
        onSelect={selectRail}
      />
      <div className="gmail-main">
        <div className="gmail-topbar">
          <SearchField
            ref={searchInputRef}
            className="max-w-[520px]"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery('')}
            onKeyDown={onSearchKeyDown}
            placeholder="Search all mail"
            trailing={!query && <Keys keys={['/']} />}
          />
          {/* Inbox vs Drafts moved to the filter rail — the topbar keeps only
              the icon actions. */}
          <div className="gmail-topbar-actions">
            <IconButton
              size="lg"
              onClick={() => setInstructionsOpen(true)}
              label="Email agent instructions"
              tooltip="Email agent instructions"
            >
              <SlidersHorizontal size={18} />
            </IconButton>
            <IconButton
              size="lg"
              onClick={() => { if (view === 'drafts') void loadDrafts(); else void refresh() }}
              label="Refresh"
            >
              {(view === 'drafts' ? draftsLoading : refreshing) ? <Spinner /> : <RefreshCw size={18} />}
            </IconButton>
            <IconButton size="lg" onClick={() => setComposeOpen(true)} label="Compose new email">
              <SquarePen size={18} />
            </IconButton>
          </div>
        </div>

        {/* The split tab bar (2026-12-19): Tab / Shift+Tab and 1–9 walk it. */}
        {!query.trim() && view === 'inbox' && hasAny && (
          <SplitTabBar
            tabs={tabs}
            active={inboxFilter}
            splits={shownSplits}
            unread={tabUnread}
            onSelect={(tab) => {
              const id = splitIdOf(tab)
              selectRail(id ? { kind: 'split', id } : { kind: tab as Exclude<InboxTab, `split:${string}`> })
            }}
            onManage={() => setSplitsDialog(null)}
          />
        )}

        {query.trim() ? (
          searchError && visibleSearchResults.length === 0 ? (
            <div className="gmail-empty-state">Could not search: {searchError}</div>
          ) : visibleSearchResults.length > 0 ? (
            <div className="gmail-list" aria-label="Search results">
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>Search results</span>
                  <span>
                    {visibleSearchResults.length} thread{visibleSearchResults.length === 1 ? '' : 's'}
                    {searching ? ' · searching all mail…' : ''}
                  </span>
                </div>
                {visibleSearchResults.map((t) => renderRow(t))}
              </section>
            </div>
          ) : (
            <div className="gmail-empty-state">
              {searching ? 'Searching all mail…' : `No results for “${query.trim()}”.`}
            </div>
          )
        ) : view === 'drafts' ? (
          draftsError && drafts.length === 0 ? (
            <div className="gmail-empty-state">Could not load drafts: {draftsError}</div>
          ) : drafts.length > 0 ? (
            <div className="gmail-list" aria-label="Drafts">
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>Drafts</span>
                  <span>{drafts.length} draft{drafts.length === 1 ? '' : 's'}</span>
                </div>
                {visibleDrafts.map(renderDraftRow)}
              </section>
            </div>
          ) : (
            draftsLoading
              ? <div className="gmail-empty-state">Loading drafts…</div>
              : <div className="gmail-empty-state"><EmptyState align="center" icon={<SquarePen />} title="No drafts yet" /></div>
          )
        ) : inboxFilter === 'snoozed' ? (
          <div className="gmail-list" aria-label="Snoozed">
            <section className="gmail-section">
              <div className="gmail-list-header">
                <span>Snoozed</span>
                <span>{visibleSnoozed.length} thread{visibleSnoozed.length === 1 ? '' : 's'}</span>
              </div>
              {visibleSnoozed.length === 0 && (
                <div className="gmail-caughtup">Nothing snoozed. Press H on a thread to snooze it.</div>
              )}
              {visibleSnoozed.map((t) => renderRow(t, null, t.snoozedUntil ? formatSnoozeTime(new Date(t.snoozedUntil), new Date()) : null, true))}
            </section>
          </div>
        ) : inboxFilter === 'outbox' ? (
          <OutboxList onRetryAll={() => { void retryAllOutbox() }} />
        ) : inboxFilter === 'muted' ? (
          <div className="gmail-list" aria-label="Muted">
            <section className="gmail-section">
              <div className="gmail-list-header">
                <span>Muted</span>
                <span>{visibleMuted.length} thread{visibleMuted.length === 1 ? '' : 's'}</span>
              </div>
              {visibleMuted.length === 0 ? (
                <div className="gmail-caughtup">Nothing muted. Press Shift+M on a thread to keep its replies out of the inbox.</div>
              ) : (
                <div className="gmail-caughtup">Replies stay out of the inbox. Mail sent To: you unmutes a thread. Shift+M unmutes; pick rows with x to unmute several.</div>
              )}
              {visibleMuted.map((t) => renderRow(t, null, 'Muted', true))}
            </section>
          </div>
        ) : inboxFilter === 'reminders' ? (
          <div className="gmail-list" aria-label="Reminders">
            <section className="gmail-section">
              <div className="gmail-list-header">
                <span>Reminders</span>
                <span>{visibleReminders.length} thread{visibleReminders.length === 1 ? '' : 's'}</span>
              </div>
              {visibleReminders.length === 0 && (
                <div className="gmail-caughtup">No reminders waiting. Press {isMac ? '⌘⇧R' : 'Ctrl+Shift+R'} on a thread, or Remind in the composer.</div>
              )}
              {visibleReminders.map((t) => renderRow(t, null, t.reminderAt ? formatSnoozeTime(new Date(t.reminderAt), new Date()) : null, true))}
            </section>
          </div>
        ) : error && !hasAny ? (
          <div className="gmail-empty-state">Could not load mail: {error}</div>
        ) : hasAny ? (
          <div className="gmail-list" aria-label="Recent emails">
            {(inboxFilter === 'all' || inboxFilter === 'important') && (visibleNeedsYou.length > 0 ? (
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>Important - Needs you</span>
                  <span>
                    {visibleNeedsYou.length}{important.hasReachedEnd ? '' : '+'} thread{visibleNeedsYou.length === 1 ? '' : 's'}
                  </span>
                </div>
                {withDateDividers(visibleNeedsYou, (t) => renderRow(t, 'important', t.draft_response ? 'Reply ready' : null))}
              </section>
            ) : important.hasReachedEnd && !important.loadingPage ? (
              <div className="gmail-caughtup">You’re caught up — nothing needs a reply.</div>
            ) : null)}
            {(inboxFilter === 'all' || inboxFilter === 'important') && visibleWaiting.length > 0 && (
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>Important - Waiting on them</span>
                  <span>
                    {visibleWaiting.length}{important.hasReachedEnd ? '' : '+'} thread{visibleWaiting.length === 1 ? '' : 's'}
                  </span>
                </div>
                {withDateDividers(visibleWaiting, (t) => renderRow(t, 'important', waitingChip(t), true))}
              </section>
            )}
            {/* Pages of "Important" feed both sections above, so the sentinel
                lives after them rather than inside either one. */}
            {(inboxFilter === 'all' || inboxFilter === 'important') && important.threads.length > 0 && !important.hasReachedEnd && (
              <SectionSentinel
                disabled={important.loadingPage || important.hasReachedEnd}
                onIntersect={() => loadNextPage('important')}
                loading={important.loadingPage}
              />
            )}
            {/* Loading stays lazy (chained on Important exhausting), but once
                loaded the section never unmounts: silent live reloads reset
                Important to page 1 (hasReachedEnd → false), and gating the
                render on it made this whole section vanish on every sync. */}
            {inboxFilter === 'vip' && (
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>VIP</span>
                  <span>{visibleVip.length}{important.hasReachedEnd ? '' : '+'} thread{visibleVip.length === 1 ? '' : 's'}</span>
                </div>
                {visibleVip.length === 0 && !important.loadingPage && (
                  <div className="gmail-caughtup">
                    {(vips ?? []).length === 0 ? 'No VIPs yet. Press V on a thread to make its sender one.' : 'Nothing from your VIPs right now.'}
                  </div>
                )}
                {withDateDividers(visibleVip, (t) => renderRow(t, importantThreadIds.has(t.threadId) ? 'important' : 'other'))}
                {/* VIP threads live in Important; deeper pages may hold more. */}
                {!important.hasReachedEnd && (
                  <SectionSentinel
                    disabled={important.loadingPage}
                    onIntersect={() => loadNextPage('important')}
                    loading={important.loadingPage}
                  />
                )}
              </section>
            )}
            {activeSplit && (
              <section className="gmail-section" data-testid="email-split-section">
                <div className="gmail-list-header">
                  <span>{activeSplit.name}</span>
                  <span>
                    {visibleSplit.length}{important.hasReachedEnd && other.hasReachedEnd ? '' : '+'} thread{visibleSplit.length === 1 ? '' : 's'}
                    {visibleSplit.length > 0 && (
                      <TextButton className="ml-3" onClick={() => void archiveSplitAction(activeSplit)}>Archive all</TextButton>
                    )}
                  </span>
                </div>
                {visibleSplit.length === 0 && !important.loadingPage && !other.loadingPage && (
                  <div className="gmail-caughtup">Nothing in {activeSplit.name} right now.</div>
                )}
                {withDateDividers(visibleSplit, (t) => renderRow(t, importantThreadIds.has(t.threadId) ? 'important' : 'other'))}
                {/* A split spans both sections; deeper pages of either may hold more. */}
                {(!important.hasReachedEnd || !other.hasReachedEnd) && (
                  <SectionSentinel
                    disabled={important.loadingPage || other.loadingPage}
                    onIntersect={() => loadNextPage(important.hasReachedEnd ? 'other' : 'important')}
                    loading={important.loadingPage || other.loadingPage}
                  />
                )}
              </section>
            )}
            {inboxFilter === 'reply-ready' && (
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>Reply ready</span>
                  <span>{visibleReplyReady.length} thread{visibleReplyReady.length === 1 ? '' : 's'}</span>
                </div>
                {visibleReplyReady.length === 0 && !important.loadingPage && !other.loadingPage && (
                  <div className="gmail-caughtup">No drafted replies right now.</div>
                )}
                {withDateDividers(visibleReplyReady, (t) => renderRow(t, importantThreadIds.has(t.threadId) ? 'important' : 'other'))}
                {/* Deeper pages of either section may hold more drafted replies. */}
                {(!important.hasReachedEnd || !other.hasReachedEnd) && (
                  <SectionSentinel
                    disabled={important.loadingPage || other.loadingPage}
                    onIntersect={() => loadNextPage(important.hasReachedEnd ? 'other' : 'important')}
                    loading={important.loadingPage || other.loadingPage}
                  />
                )}
              </section>
            )}
            {(inboxFilter === 'all' || inboxFilter === 'other') && (other.threads.length > 0 || otherCategory !== null || inboxFilter === 'other') && (
              <section className="gmail-section">
                <div className="gmail-list-header">
                  <span>Everything else</span>
                  <span>
                    {other.threads.length}{other.hasReachedEnd ? '' : '+'} thread{other.threads.length === 1 ? '' : 's'}
                  </span>
                </div>
                {Object.keys(categoryCounts).length > 0 && (
                  <div className="gmail-category-pills">
                    {orderedCategoryIds(emailLabels, categoryCounts).map((cat) => (
                      <Button
                        key={cat}
                        variant="outline"
                        size="xs"
                        pill
                        aria-pressed={otherCategory === cat}
                        onClick={() => setOtherCategory((prev) => (prev === cat ? null : cat))}
                      >
                        {labelNameFor(emailLabels, cat)} <span className="gmail-category-pill-count">{categoryCounts[cat]}</span>
                      </Button>
                    ))}
                    {otherCategory && otherCategory !== 'unclassified' && (
                      <Button
                        variant="secondary"
                        size="xs"
                        pill
                        className="ml-auto"
                        disabled={bulkArchiving}
                        onClick={() => void archiveCategoryAction(otherCategory)}
                      >
                        {bulkArchiving
                          ? 'Archiving…'
                          : `Archive all ${categoryCounts[otherCategory] ?? ''} ${labelNameFor(emailLabels, otherCategory).toLowerCase()}`}
                      </Button>
                    )}
                  </div>
                )}
                {other.threads.length === 0 && !other.loadingPage && (otherCategory !== null ? (
                  <div className="gmail-caughtup">Nothing filed as {labelNameFor(emailLabels, otherCategory).toLowerCase()}.</div>
                ) : inboxFilter === 'other' ? (
                  <div className="gmail-caughtup">Nothing here yet.</div>
                ) : null)}
                {visibleOther.map((t) => renderRow(t, 'other'))}
                {!other.hasReachedEnd && (
                  <SectionSentinel
                    disabled={other.loadingPage || other.hasReachedEnd}
                    onIntersect={() => loadNextPage('other')}
                    loading={other.loadingPage}
                  />
                )}
              </section>
            )}
          </div>
        ) : needsEmailConnect || needsEmailReconnect ? (
          <div className="gmail-empty-state">
            <EmptyState
              align="center"
              icon={<Mail />}
              title={needsEmailReconnect ? 'Reconnect your email' : 'Connect your email'}
              action={
                <Button variant="outline" onClick={() => setSettingsOpen(true)}>
                  <Mail />
                  {needsEmailReconnect ? 'Reconnect your email' : 'Connect your email'}
                </Button>
              }
            >
              {needsEmailReconnect
                ? 'Reconnect your email to enable sync and actions.'
                : 'Connect your email to see your inbox here.'}
            </EmptyState>
          </div>
        ) : (
          initialLoading
            ? <div className="gmail-empty-state">Loading email threads…</div>
            : <div className="gmail-empty-state"><EmptyState align="center" icon={<Mail />} title="No email threads yet">Your inbox cache is empty.</EmptyState></div>
        )}
        {pickedRows.length > 0 && listMode !== 'drafts' && (
          <EmailBatchBar
            count={pickedRows.length}
            anyUnread={pickedRows.some((t) => t.unread === true)}
            anyNotImportant={pickedRows.some((t) => !important.threads.some((i) => i.threadId === t.threadId))}
            onArchive={() => { void holdBatchAction(pickedRows.map((t) => t.threadId), 'archive') }}
            onSnooze={() => setSnoozeTarget({ threadId: pickedRows[0].threadId, threadIds: pickedRows.map((t) => t.threadId) })}
            onTrash={() => { void holdBatchAction(pickedRows.map((t) => t.threadId), 'trash') }}
            onToggleRead={() => batchMarkReadAction(pickedRows)}
            onToggleImportant={() => { void batchImportanceAction(pickedRows) }}
            onToggleVip={() => { void batchVipAction(pickedRows) }}
            onClear={clearPicked}
          />
        )}
      </div>
      {contactDrawer}
      {composeOpen && <ComposeBox mode="new" initialTo={composeTo} onClose={closeCompose} />}
      {editingDraft && (
        <ComposeBox
          mode="draft"
          thread={editingDraft}
          selfEmail={emailConnection?.email ?? ''}
          onClose={closeDraftEditor}
        />
      )}
      {editingOutbox && (
        <ComposeBox
          key={editingOutbox.queueId}
          mode="draft"
          thread={editingOutbox.thread}
          selfEmail={emailConnection?.email ?? ''}
          outboxQueueId={editingOutbox.queueId}
          initialAttachments={editingOutbox.attachments}
          onClose={() => { setEditingOutbox(null); void loadOutbox() }}
        />
      )}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} defaultTab="connections" />
      <EmailShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <SplitsDialog
        open={splitsDialog !== undefined}
        onOpenChange={(open) => { if (!open) { setSplitsDialog(undefined); newSplitEntryRef.current = null } }}
        draft={splitsDialog ?? null}
        splits={splits}
        labels={emailLabels}
        onSave={saveSplitAction}
        onDelete={(split) => void deleteSplitAction(split)}
        onReorder={reorderSplitsAction}
        onToggle={toggleSplitAction}
      />
      <MoveToSplitPicker
        open={moveTarget !== null}
        onOpenChange={(open) => { if (!open) setMoveTarget(null) }}
        sender={moveSender.address}
        domain={moveSender.domain}
        splits={shownSplits}
        currentSplitId={moveTarget ? splitOfThread(moveTarget) : null}
        onMove={(id, scope) => void moveSenderAction(id, scope)}
        onNew={(scope) => newSplitForSender(scope)}
      />
      {splitArchiveDialog}
      <EmailCommandPalette
        commands={paletteCommands}
        returnFocus={paletteReturnFocus}
        onOpenChange={(open) => { if (!open) setPaletteCommands(null) }}
        onRun={runCommand}
      />
      <SnoozePicker
        open={snoozeTarget !== null}
        snoozedUntil={snoozeTarget?.snoozedUntil}
        onOpenChange={(open) => { if (!open) setSnoozeTarget(null) }}
        onPick={pickSnooze}
        onUnsnooze={snoozeTarget?.snoozedUntil ? () => { void unsnoozeTarget() } : undefined}
      />
      <SnoozePicker
        open={reminderTarget !== null}
        snoozedUntil={reminderTarget?.reminderAt}
        onOpenChange={(open) => { if (!open) setReminderTarget(null) }}
        title={reminderTarget?.thread.reminderDueAt ? 'Remind me again…' : 'Remind me…'}
        optionsFor={reminderOptions}
        submitLabel="Remind"
        currentPrefix="Reminder set for"
        clearLabel="Remove reminder"
        onPick={(until) => { void pickReminder(until) }}
        onUnsnooze={reminderTarget?.reminderAt ? () => {
          const id = reminderTarget.thread.threadId
          setReminderTarget(null)
          void clearReminderFor(id, 'removed')
        } : undefined}
      >
        <ReminderTriggerToggle trigger={reminderTrigger} onChange={setReminderTrigger} />
      </SnoozePicker>
      <EmailInstructionsDialog open={instructionsOpen} onOpenChange={setInstructionsOpen} onSaved={() => void refreshLabels()} />
    </div>
    </OutboxContext.Provider>
  )
}

function SectionSentinel({
  disabled,
  onIntersect,
  loading,
}: {
  disabled: boolean
  onIntersect: () => void
  loading: boolean
}) {
  const sentinelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (disabled) return
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        onIntersect()
      }
    }, { rootMargin: '200px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [disabled, onIntersect])

  return (
    <div ref={sentinelRef} className="gmail-section-sentinel" aria-hidden>
      {loading ? <Spinner size="sm" /> : null}
    </div>
  )
}
