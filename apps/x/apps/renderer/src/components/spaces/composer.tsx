import { invokeSpace } from '@/lib/spaces-invoke'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { SearchMenu } from '@/components/search-menu'
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import type { EditorView } from '@tiptap/pm/view'
import { uploadInputFor } from '@/lib/spaces-upload'
import { ArrowUp, BarChart3, Clock, Eye, FileText, KeyRound, Loader2, LoaderIcon, Mic, Paperclip, Plus, Route, Send, ShieldCheck, Sparkles, Square, Terminal, Type, X as XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSpaceNames } from '@/hooks/use-spaces'
import { ModelSelector } from '@/components/model-selector'
import type { ModelSelection } from '@/hooks/use-models'
import type { spaces } from '@x/shared'
import { VoiceWaveform } from '@/components/chat-input-with-mentions'
import { useVoiceMode } from '@/hooks/useVoiceMode'
import { useVoiceInputAvailable } from '@/hooks/use-voice-available'
import { CALL_VOICE_HOLDER, acquireVoice, releaseVoice, voiceOwnerId } from '@/lib/voice-ownership'
import { caretContext, closeFenceLine, composerExtensions, composerMarkdown, openFenceLine, type CaretContext } from '@/components/spaces/composer-editor'
import { RichFormattingToolbar } from '@/components/spaces/composer-toolbar'
import { MentionMenu, useMentionAutocomplete } from '@/components/spaces/mention-autocomplete'
import { isDirectImageUrl, useSpaceRefs } from '@/components/spaces/space-markdown'
import '@/styles/space-composer.css'
import { noteEmojiUsed, replaceShortcodes, searchEmoji, type EmojiEntry } from '@/lib/emoji-data'
import { containsRowboatAddress, mentionedMemberIds } from '@/lib/spaces-mentions'
import { AgentPicksContext, type AgentOptionValues, type AgentPicks } from '@/components/spaces/agent-picks'
import { InvocationsContext } from '@/hooks/use-message-invocations'
import { AddSecretDialog, DraftSecretChips, type DraftSecret } from '@/components/spaces/message-secrets'
import { useMemberNames } from '@/components/spaces/member-text'
import { mentionsAnyone } from '@x/shared/dist/spaces.js'
import type { AutoRouteMode } from '@/lib/spaces-auto-route'
import { draftStorageKey, readComposerPicks, writeComposerPicks } from '@/lib/spaces-thread-draft'
import { schedulePresets } from '@/lib/spaces-schedule'
import { blobAppUrl, blobWireUrl, formatBytes, isImageMime } from '@/lib/spaces-presentation'
import { toast } from '@/lib/toast'

// The space composer. A plain message box — Enter sends, Shift+Enter breaks a
// line — with two things layered on: `@` autocompletes the org's people,
// @here (notify everyone online), @rowboat, the org's spaces (#Name
// references) and — once a query exists — files from every shared space
// (picked files land as plain markdown links),
// and the moment the draft addresses @rowboat, a strip of agent options
// (model · permissions · search · terminal) appears; they ride along with the
// invocation for that one turn. The message itself always goes to the team.
//
// Attachments (the + menu · paste · drag-drop) upload at ATTACH time, not send
// time — send is instant and can't fail on a slow upload (the two-phase upload
// model, spec §6). Chips keep insertion order regardless of completion order;
// send appends each done attachment as a canonical blob link on the wire.

interface AttachmentState {
    id: number
    name: string
    mime: string
    size: number
    status: 'uploading' | 'done' | 'error'
    hash?: string
    /** Pixel dimensions from the org's upload sniff (images) — ride the wire link as ?w=&h=. */
    width?: number
    height?: number
    error?: string
}


/** Per-turn agent options, sent with the invocation when the draft addresses @rowboat. */
export interface AgentOptions {
    model?: { provider: string; model: string; effort?: 'low' | 'medium' | 'high' }
    permissionMode?: 'auto' | 'manual'
    searchEnabled?: boolean
    codeMode?: 'claude' | 'codex'
    /** Options picked for agent members the text mentions, by agent id (Harbor spec §8, 2026-09-30). */
    members?: AgentOptionValues
    /** Secrets for the members the text mentions (Harbor spec §8, 2026-11-04): only they read the values. */
    secrets?: DraftSecret[]
}

/**
 * One row a command offers for what is typed after it (2026-11-05, /session):
 * the first is the default, so Enter picks it.
 */
export interface SlashChoice {
    key: string
    label: string
    detail?: string
    icon?: ReactNode
    /** A heading above this row and the ones after it, until the next. */
    section?: string
    /** Shown, not pickable: says what is still missing. */
    disabled?: boolean
    run: () => void | Promise<void>
}

/** A pane-provided slash command; `args` absent = picking it runs immediately. */
export interface SlashCommand {
    name: string
    /** Argument placeholder shown in the menu, e.g. '<file>'. */
    args?: string
    hint: string
    run: (args: string) => void | Promise<void>
    /** Rows to pick from while the argument is typed, in place of the usage hint. */
    choices?: (args: string) => SlashChoice[]
}

type CommandEntry = Omit<SlashCommand, 'run'> & { run?: SlashCommand['run'] }

// Spaces redesign (2026-10-21): the formatting bar is hidden by default behind
// the "Aa" toggle; the choice is per install, shared by every composer.
const FORMATTING_OPEN_KEY = 'spaces:formattingOpen'

function readFormattingOpen(): boolean {
    try {
        return window.localStorage.getItem(FORMATTING_OPEN_KEY) === '1'
    } catch {
        return false
    }
}

/** Built into the composer itself: /ask rewrites to an @rowboat message and sends. */
const ASK_COMMAND: CommandEntry = { name: 'ask', args: '<question>', hint: 'Ask your Rowboat — same as @rowboat' }

/** A draft that IS a command: "/name" or "/name args". */
const COMMAND_RE = /^\/([a-zA-Z]+)(?:\s+([\s\S]*))?$/

// The dictation cleanup pass: the background-agents model turns raw speech
// ("um so I was thinking...") into a message you'd post in Slack. Strictly
// best-effort — any failure, empty result, or timeout falls back to the raw
// transcript; cleanup never loses a dictation.
const FORMAT_DICTATION_TIMEOUT_MS = 15_000

async function formatTranscript(raw: string): Promise<string> {
    try {
        const res = await Promise.race([
            window.ipc.invoke('voice:formatDictation', { text: raw }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), FORMAT_DICTATION_TIMEOUT_MS)),
        ])
        return res?.text?.trim() || raw
    } catch {
        return raw
    }
}

export function Composer({ placeholder, onSend, onSchedule, onCreatePoll, busy, autoFocus, onType, seed, draftKey, commands = [], autoRoute, submit, onDraftChange, onEscape, followUpAgentId, focusNonce, threadRootId, above }: {
    placeholder: string
    /** A new value puts the caret at the end of the box (the inline view's Reply, 2026-12-05). */
    focusNonce?: number
    /**
     * Post the message. Resolve 'keep' to leave the draft in the box (the
     * pane is holding it for a confirmation); throw to keep it after a
     * failure the pane has reported.
     */
    onSend: (body: string, agent?: AgentOptions) => Promise<void | 'keep'>
    /** Send-later: the clock menu hands the built body + fire time here. */
    onSchedule?: (body: string, at: Date) => Promise<void>
    /** Opens the poll creation dialog (same flow as /poll) — an item in the + menu. */
    onCreatePoll?: () => void
    busy: boolean
    autoFocus?: boolean
    /** Called on every keystroke — drives the typing presence lease. */
    onType?: () => void
    /** Prefill (e.g. "Ask @rowboat about this"); a new nonce re-applies it. `append` adds to the draft instead of replacing it. */
    seed?: { text: string; nonce: number; append?: boolean } | null
    /**
     * Persist the unsent text under this key (per install, like read marks) —
     * switching spaces or restarting the app hands the draft back. Sending
     * clears it. Attachments are not persisted; they re-upload on return.
     */
    draftKey?: string
    /** Surface-specific slash commands (a "/" draft opens the menu; /ask is built in). */
    commands?: SlashCommand[]
    /**
     * The stream composer's Auto toggle (2026-09-22): on, Jev picks where the
     * message lands (the stream, or the open thread it continues) at send
     * time. Preview (2026-09-23, the default) opens that thread with the reply
     * staged; Post sends it there. Absent = no toggle (a thread composer
     * already has a destination).
     */
    autoRoute?: { mode: AutoRouteMode; onToggle: () => void; onModeChange: (mode: 'preview' | 'post') => void }
    /** A pane's own confirm button: a new nonce sends what is in the box, exactly as the arrow would. */
    submit?: { nonce: number } | null
    /** Every change to the box's markdown, for a pane that follows the text (Auto's tag chips). */
    onDraftChange?: (draft: string) => void
    /** Esc with no popover open. Return true to consume it (a pane closing its notice). */
    onEscape?: () => boolean
    /**
     * The agent a reply that mentions nobody goes to (a thread follow-up,
     * 2026-10-27): its options are offered and sent as if the draft mentioned
     * it (2026-10-29). Absent when the reply goes to people only.
     */
    followUpAgentId?: string
    /** The thread a reply goes into: its agents' last settings are the usual ones their carets show (2026-12-05). */
    threadRootId?: string
    /** Drawn above the box inside the composer's picks: the follow-up line, whose caret opens its agent's options. */
    above?: ReactNode
}) {
    const [draft, setDraft] = useState(() => (draftKey ? window.localStorage.getItem(draftStorageKey(draftKey)) ?? '' : ''))
    // Options picked for agent members on their chips (agent-chip.tsx), sent only for agents the text mentions. Kept
    // with the draft (2026-11-07); since 2026-12-05 they belong to the message and sending clears them.
    const [memberOptions, setMemberOptions] = useState<AgentOptionValues>(() => (draftKey ? readComposerPicks(draftKey).agents ?? {} : {}))
    useEffect(() => {
        if (!draftKey) return
        try {
            if (draft) window.localStorage.setItem(draftStorageKey(draftKey), draft)
            else window.localStorage.removeItem(draftStorageKey(draftKey))
        } catch {
            // Quota/private mode: the draft just doesn't persist.
        }
    }, [draftKey, draft])
    const [appliedSeed, setAppliedSeed] = useState<number | null>(null)
    // The pane's follower of the text, through a ref like the other callbacks.
    const onDraftChangeRef = useRef(onDraftChange)
    useEffect(() => {
        onDraftChangeRef.current?.(draft)
    }, [draft])

    // ------------------------------------------------------------------
    // The rich input (TipTap). The editor owns what you see; `draft` is the
    // serialized markdown mirror, re-derived on every update, so drafts,
    // slash commands, @rowboat detection and buildBody all keep reading the
    // exact string a textarea used to hold. Editor callbacks go through
    // latest-closure refs — the instance is created once per mount.
    // ------------------------------------------------------------------
    const placeholderRef = useRef(placeholder)
    const onTypeRef = useRef(onType)
    const keydownRef = useRef<(view: EditorView, event: KeyboardEvent) => boolean>(() => false)
    const pasteRef = useRef<(event: ClipboardEvent) => boolean>(() => false)
    const dropRef = useRef<(event: DragEvent) => boolean>(() => false)
    /** Where the caret sits (text-before-caret + doc position) — drives the :emoji: autocomplete. */
    const [context, setContext] = useState<CaretContext | null>(null)

    const editor = useEditor({
        // The getter runs inside Placeholder's decoration pass (post-render,
        // in the editor), never during this render — safe despite the ref read.
        extensions: composerExtensions(() => placeholderRef.current),
        content: draft,
        autofocus: autoFocus ? 'end' : false,
        editorProps: {
            handleKeyDown: (view, event) => keydownRef.current(view, event),
            handlePaste: (_view, event) => pasteRef.current(event),
            handleDrop: (_view, event) => dropRef.current(event),
        },
        onUpdate: ({ editor: ed }) => {
            setDraft(composerMarkdown(ed))
            setContext(caretContext(ed))
            onTypeRef.current?.()
        },
        onSelectionUpdate: ({ editor: ed }) => setContext(caretContext(ed)),
    })

    // --- attachments ---------------------------------------------------------
    const refs = useSpaceRefs()
    const [attachments, setAttachments] = useState<AttachmentState[]>([])
    const attachmentIdRef = useRef(0)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    // Depth counter so nested dragenter/dragleave can't flicker the overlay.
    const dragDepthRef = useRef(0)
    const [dragOver, setDragOver] = useState(false)

    const addFiles = (files: File[]) => {
        if (!refs || files.length === 0) return
        for (const file of files) {
            const id = ++attachmentIdRef.current
            const name = file.name || 'pasted-image.png'
            // The chip appears immediately in drop order; the upload fills it in
            // whenever it completes (slot reservation, so order is stable).
            setAttachments((prev) => [
                ...prev,
                { id, name, mime: file.type || 'application/octet-stream', size: file.size, status: 'uploading' },
            ])
            void (async () => {
                try {
                    const input = await uploadInputFor(file)
                    const res = await invokeSpace('spaces:uploadBlob', {
                        orgId: refs.orgId,
                        spaceId: refs.spaceId,
                        ...input,
                        name,
                        ...(file.type ? { mime: file.type } : {}),
                    })
                    setAttachments((prev) =>
                        prev.map((a) => (a.id === id
                            ? {
                                  ...a,
                                  status: 'done',
                                  hash: res.blob.hash,
                                  mime: res.blob.mime,
                                  size: res.blob.size,
                                  ...(res.blob.width && res.blob.height ? { width: res.blob.width, height: res.blob.height } : {}),
                              }
                            : a)),
                    )
                } catch (err) {
                    const message = err instanceof Error ? err.message : 'upload failed'
                    setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, status: 'error', error: message } : a)))
                    toast(`Could not upload ${name}: ${message}`, 'error')
                }
            })()
        }
    }

    const removeAttachment = (id: number) => setAttachments((prev) => prev.filter((a) => a.id !== id))
    const uploading = attachments.some((a) => a.status === 'uploading')

    const dragHasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files')
    const onDragEnter = (e: React.DragEvent) => {
        if (!refs || !dragHasFiles(e)) return
        e.preventDefault()
        dragDepthRef.current += 1
        setDragOver(true)
    }
    const onDragLeave = (e: React.DragEvent) => {
        if (!refs || !dragHasFiles(e)) return
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragOver(false)
    }
    const onDrop = (e: React.DragEvent) => {
        if (!refs || !dragHasFiles(e)) return
        e.preventDefault()
        dragDepthRef.current = 0
        setDragOver(false)
        addFiles(Array.from(e.dataTransfer.files))
    }
    // Pasted files attach; a pasted direct image address (a GIF link) becomes
    // the image itself, nothing re-hosted — but only when the paste IS the
    // URL; a URL inside a sentence stays as typed.
    const handleEditorPaste = (event: ClipboardEvent): boolean => {
        const data = event.clipboardData
        if (refs && data) {
            const files = Array.from(data.items)
                .filter((item) => item.kind === 'file')
                .map((item) => item.getAsFile())
                .filter((f): f is File => f !== null)
            if (files.length > 0) {
                addFiles(files)
                return true
            }
        }
        const text = data?.getData('text/plain').trim() ?? ''
        if (text && !/\s/.test(text) && isDirectImageUrl(text) && editor) {
            editor.chain().focus().insertContent({ type: 'image', attrs: { src: text } }).run()
            return true
        }
        return false
    }
    // Files dropped on the editor belong to the container's drop handler (the
    // overlay + addFiles above) — only stop ProseMirror from inserting.
    const editorDropGuard = (event: DragEvent): boolean =>
        !!(refs && event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files'))

    // Agent options — only meaningful (and only shown) when @rowboat is addressed.
    const [model, setModel] = useState<ModelSelection | null>(() => (draftKey ? readComposerPicks(draftKey).model ?? null : null))
    useEffect(() => {
        if (draftKey) writeComposerPicks(draftKey, { ...(model ? { model } : {}), agents: memberOptions })
    }, [draftKey, model, memberOptions])
    const [permissionMode, setPermissionMode] = useState<'auto' | 'manual'>('auto')
    const [searchEnabled, setSearchEnabled] = useState(false)
    const [codeMode, setCodeMode] = useState<'claude' | 'codex' | null>(null)
    const [codeModeAvailable, setCodeModeAvailable] = useState(false)
    useEffect(() => {
        const load = () => {
            window.ipc.invoke('codeMode:getConfig', null)
                .then((r) => setCodeModeAvailable(r.enabled))
                .catch(() => setCodeModeAvailable(false))
        }
        load()
        window.addEventListener('code-mode-config-changed', load)
        return () => window.removeEventListener('code-mode-config-changed', load)
    }, [])

    // Apply a new seed by rebuilding the doc from its markdown. Append (the
    // profile popover's "Mention") joins a draft in progress; a plain seed
    // replaces it (quote-reply, ask-rowboat). Caret lands at the end.
    useEffect(() => {
        if (!editor || !seed || seed.nonce === appliedSeed) return
        setAppliedSeed(seed.nonce)
        const current = composerMarkdown(editor)
        const next = seed.append && current ? `${current}${/\s$/.test(current) ? '' : ' '}${seed.text}` : seed.text
        editor.commands.setContent(next)
        setDraft(composerMarkdown(editor))
        editor.commands.focus('end')
    }, [editor, seed, appliedSeed])

    // --- @ autocomplete ------------------------------------------------------
    // The shared hook (same popup the inline message editor uses) — it rides
    // the editor's own events and reads its sources off the pane's refs, so
    // no wiring through onUpdate or props here. The menu portals out and
    // measures against the box, hence the element in state.
    const [box, setBox] = useState<HTMLDivElement | null>(null)
    const mention = useMentionAutocomplete(editor)
    const showMentions = mention.show

    // --- :emoji: autocomplete ------------------------------------------------
    // ":fi" at the caret offers 🔥 etc.; a completed ":fire:" left as text
    // still converts at send time (replaceShortcodes).
    const emojiMatch = useMemo(() => {
        if (!context) return null
        const m = /(^|[\s([{]):([a-z0-9_+-]{2,})$/.exec(context.text)
        if (!m) return null
        return { query: m[2]!, from: context.from - m[2]!.length - 1, to: context.from }
    }, [context])
    const emojiCandidates = useMemo<EmojiEntry[]>(() => (emojiMatch ? searchEmoji(emojiMatch.query, 8) : []), [emojiMatch])
    const [emojiIndex, setEmojiIndex] = useState(0)
    const [emojiDismissed, setEmojiDismissed] = useState(false)
    const emojiQuery = emojiMatch?.query ?? null
    const [lastEmojiQuery, setLastEmojiQuery] = useState<string | null>(null)
    if (emojiQuery !== lastEmojiQuery) {
        setLastEmojiQuery(emojiQuery)
        setEmojiIndex(0)
        setEmojiDismissed(false)
    }
    const pickEmoji = (entry: EmojiEntry) => {
        if (!emojiMatch || !editor) return
        noteEmojiUsed(entry.e)
        editor.chain().focus().deleteRange({ from: emojiMatch.from, to: emojiMatch.to }).insertContent({ type: 'text', text: `${entry.e} ` }).run()
    }

    // --- slash commands ------------------------------------------------------
    // "/name" (no space yet) filters the menu; "/name args" pins the matched
    // command's usage hint above the box; Enter runs it via send().
    // /ask is your own Rowboat, which runs on your machine (LOCAL_RUNTIME).
    const allCommands: CommandEntry[] = LOCAL_RUNTIME ? [ASK_COMMAND, ...commands] : commands
    const cmdMenuMatch = /^\/([a-zA-Z]*)$/.exec(draft)
    const cmdQuery = cmdMenuMatch?.[1]?.toLowerCase() ?? null
    const cmdCandidates = cmdQuery !== null ? allCommands.filter((c) => c.name.startsWith(cmdQuery)) : []
    const [cmdIndex, setCmdIndex] = useState(0)
    const [cmdDismissed, setCmdDismissed] = useState(false)
    const [lastCmdQuery, setLastCmdQuery] = useState<string | null>(null)
    if (cmdQuery !== lastCmdQuery) {
        setLastCmdQuery(cmdQuery)
        setCmdIndex(0)
        setCmdDismissed(false)
    }
    const showCommands = !showMentions && !cmdDismissed && cmdCandidates.length > 0
    const showEmoji = !showMentions && !showCommands && !emojiDismissed && emojiCandidates.length > 0
    const activeCommand = (() => {
        const m = /^\/([a-zA-Z]+)\s/.exec(draft)
        return m ? allCommands.find((c) => c.name === m[1]!.toLowerCase()) ?? null : null
    })()

    // A command's rows for what follows it (2026-11-05, /session): New first,
    // then what there is to jump to. Enter picks; Esc falls back to the hint.
    const activeArgs = activeCommand ? draft.replace(/^\/[a-zA-Z]+\s/, '') : ''
    const choices = !showCommands && !showMentions && activeCommand?.choices ? activeCommand.choices(activeArgs) : []
    const [choiceIndex, setChoiceIndex] = useState(0)
    const [choicesDismissed, setChoicesDismissed] = useState(false)
    const [lastChoiceDraft, setLastChoiceDraft] = useState(draft)
    if (draft !== lastChoiceDraft) {
        setLastChoiceDraft(draft)
        setChoiceIndex(0)
        if (!activeCommand) setChoicesDismissed(false)
    }
    const showChoices = !choicesDismissed && choices.length > 0
    const pickChoice = (choice: SlashChoice | undefined) => {
        if (!choice || choice.disabled) return
        editor?.chain().clearContent().run()
        setDraft('')
        void choice.run()
    }

    const pickCommand = (c: CommandEntry) => {
        if (!editor) return
        if (c.args) {
            // Complete to "/name " — the person types the argument, Enter runs.
            editor.chain().focus().clearContent().insertContent({ type: 'text', text: `/${c.name} ` }).run()
        } else {
            editor.chain().clearContent().run()
            if (c.run) void c.run('')
        }
    }

    const insertRowboatChip = () => {
        if (!editor) return
        const { $from, empty } = editor.state.selection
        const before = empty && $from.parent.isTextblock ? $from.parent.textBetween(0, $from.parentOffset, ' ', ' ') : ''
        const needsSpace = before.length > 0 && !/\s$/.test(before)
        editor
            .chain()
            .focus()
            .insertContent([
                ...(needsSpace ? [{ type: 'text', text: ' ' }] : []),
                { type: 'mention', attrs: { kind: 'rowboat', id: null, label: 'rowboat' } },
                { type: 'text', text: ' ' },
            ])
            .run()
    }

    // --- send ----------------------------------------------------------------
    const mentioned = containsRowboatAddress(draft)
    // Spaces redesign (2026-10-21): a draft addressing @rowboat puts the whole
    // frame in an "asking" state (accent border + one-line hint). Desktop only —
    // a browser has no Rowboat to invoke (maybeInvokeRowboat), so nothing to signal.
    const asking = LOCAL_RUNTIME && mentioned
    // The hint names where the ask is posted: the team sees it, and the agent's
    // answer lands as a reply in the thread under it (lib/spaces-rowboat.ts).
    const spaceNames = useSpaceNames(refs?.orgId ?? '')
    const spaceName = refs ? spaceNames.get(refs.spaceId) : undefined
    const askHint = spaceName
        ? `${refs?.directWith ? `Sent to ${spaceName}` : `Posted to #${spaceName}`}. Your Rowboat replies in the thread.`
        : 'Your Rowboat replies in the thread.'

    const [formattingOpen, setFormattingOpen] = useState(readFormattingOpen)
    const toggleFormatting = () => {
        const next = !formattingOpen
        setFormattingOpen(next)
        try {
            window.localStorage.setItem(FORMATTING_OPEN_KEY, next ? '1' : '0')
        } catch {
            // Private mode: the choice lasts for this session only.
        }
    }

    // Secrets waiting to go with the message (2026-11-04): held in memory only, never in the saved draft.
    const [secrets, setSecrets] = useState<DraftSecret[]>([])
    const [secretOpen, setSecretOpen] = useState(false)
    const memberNames = useMemberNames()
    /** Who a text's secrets go to, as Harbor decides it at post: the members it mentions, and in a DM the other member. */
    const secretReaders = (text: string) => [...new Set([...mentionedMemberIds(text), ...(refs?.directWith ? [refs.directWith] : [])])]

    const hasDoneAttachment = attachments.some((a) => a.status === 'done')
    const canSend = !busy && !uploading && (!!draft.trim() || hasDoneAttachment)

    // What an agent's latest turn in this thread ran with, as Harbor finds it (lastUsed, spec §8): the usual
    // settings its chip shows. A message outside a thread starts a conversation, which has none.
    const { byMessage } = useContext(InvocationsContext)
    const lastUsed = useCallback((agentId: string) => {
        if (!threadRootId) return {}
        let last: spaces.Invocation | undefined
        for (const list of byMessage.values()) {
            for (const i of list) {
                if (i.agentId !== agentId || i.conversation.threadRootId !== threadRootId || i.state === 'refused' || !i.options) continue
                if (!last || i.createdAt > last.createdAt || (i.createdAt === last.createdAt && i.id > last.id)) last = i
            }
        }
        return last?.options ?? {}
    }, [byMessage, threadRootId])
    const picks = useMemo<AgentPicks>(() => ({ values: memberOptions, onChange: setMemberOptions, lastUsed }), [memberOptions, lastUsed])

    /**
     * Per-turn agent options — @rowboat's whenever the outgoing text addresses
     * it, plus the options picked for any agent member the text mentions.
     */
    const agentOptionsFor = (text: string): AgentOptions | undefined => {
        const mentionedIds = new Set(mentionedMemberIds(text))
        // A follow-up reaches its agent without a mention: its picks go with it.
        if (followUpAgentId && !mentionsAnyone(text)) mentionedIds.add(followUpAgentId)
        const members = Object.fromEntries(Object.entries(memberOptions).filter(([id]) => mentionedIds.has(id)))
        const handing = secrets
        const rowboat = containsRowboatAddress(text)
        if (!rowboat && Object.keys(members).length === 0 && handing.length === 0) return undefined
        return {
            ...(rowboat
                ? {
                      ...(model ? { model: { provider: model.provider, model: model.model, ...(model.effort ? { effort: model.effort } : {}) } } : {}),
                      permissionMode,
                      ...(searchEnabled ? { searchEnabled: true } : {}),
                      ...(codeMode ? { codeMode } : {}),
                  }
                : {}),
            ...(Object.keys(members).length > 0 ? { members } : {}),
            ...(handing.length > 0 ? { secrets: handing } : {}),
        }
    }

    /** The one body builder — send and send-later produce identical wire text. */
    const buildBody = (raw: string): string => {
        const ready = attachments.filter((a) => a.status === 'done' && a.hash)
        const text = replaceShortcodes(raw)
        const attachmentLines = refs
            ? ready.map((a) => {
                  const dims = a.width && a.height ? { width: a.width, height: a.height } : undefined
                  return isImageMime(a.mime)
                      ? `![${a.name}](${blobWireUrl(refs, a.hash!, a.name, dims)})`
                      : `[${a.name}](${blobWireUrl(refs, a.hash!, a.name)})`
              })
            : []
        return [text, attachmentLines.join('\n')].filter(Boolean).join('\n\n')
    }

    const scheduleDraft = async (at: Date) => {
        if (!onSchedule || busy || uploading) return
        const raw = draft.trim()
        const m = COMMAND_RE.exec(raw)
        if (m && allCommands.some((c) => c.name === m[1]!.toLowerCase())) {
            toast('Commands run now — schedule a plain message instead', 'info')
            return
        }
        if (secrets.length > 0) {
            toast('A message with a secret is sent now — remove the secret to schedule it', 'info')
            return
        }
        const body = buildBody(raw)
        if (!body) return
        await onSchedule(body, at)
        editor?.chain().clearContent().run()
        setDraft('')
        setAttachments([])
        mention.close()
    }

    const send = async (textOverride?: string) => {
        if (busy || uploading) return
        const raw = (textOverride ?? draft).trim()
        // A command draft executes instead of posting. Unknown names fall
        // through and send as literal text — "/shrug" is somebody's message.
        if (textOverride === undefined) {
            const m = COMMAND_RE.exec(raw)
            const found = m ? allCommands.find((c) => c.name === m[1]!.toLowerCase()) : undefined
            if (m && found) {
                const args = (m[2] ?? '').trim()
                if (!args && found.args) {
                    toast(`Usage: /${found.name} ${found.args}`, 'info')
                    return
                }
                if (found.run) {
                    editor?.chain().clearContent().run()
                    setDraft('')
                    await found.run(args)
                    return
                }
                // Built-in /ask: rewrite and send through the normal path.
                await send(`[@rowboat](#rowboat) ${args}`)
                return
            }
        }
        // Each attachment lands on the wire as a canonical blob link (images
        // inline, the rest as download cards), in its own paragraph — see
        // buildBody, shared with send-later.
        const body = buildBody(raw)
        if (!body) return
        if (secrets.length > 0 && secretReaders(raw).length === 0) {
            toast('Mention who should read the secret, or remove it', 'info')
            return
        }
        // From the text actually going out — an /ask rewrite mentions @rowboat
        // even though the draft it came from didn't.
        let result: void | 'keep'
        try {
            result = await onSend(body, agentOptionsFor(raw))
        } catch {
            // The pane reported it; the draft stays in the box for another try.
            return
        }
        // Held by the pane (Auto's preview of a stream post): the words stay.
        if (result === 'keep') return
        editor?.chain().clearContent().run()
        setDraft('')
        setAttachments([])
        setSecrets([])
        setMemberOptions({})
        mention.close()
    }

    // The pane's confirm button sends what is in the box, exactly as the
    // arrow would (attachments, commands and all). Guarded by nonce, so it
    // is one send per press however many renders follow.
    const [appliedSubmit, setAppliedSubmit] = useState<number | null>(null)
    useEffect(() => {
        if (!submit || submit.nonce === appliedSubmit) return
        setAppliedSubmit(submit.nonce)
        void send()
    })

    // --- voice input ---------------------------------------------------------
    // The assistant composer's dictation UI: the mic swaps the box for a live
    // waveform + interim transcript. Two ways out, both running the cleanup
    // pass (background-agents model → Slack-ready text): Stop (■ / ↵) drops
    // the result INTO the input box — joining any typed draft — for the
    // person to edit and send; the arrow (⌘↵) posts it straight away.
    // ✕/esc discards the recording. The mic is one physical resource —
    // acquireVoice makes starting here a clean steal from any other
    // composer, and a live call is never stolen from.
    const voice = useVoiceMode()
    const voiceAvailable = useVoiceInputAvailable()
    const voiceHolderId = `space-composer:${useId()}`
    const [recording, setRecording] = useState(false)
    const recordingRef = useRef(false)
    // Stop/send accepted: STT finalize + the cleanup pass are running — the
    // bar shows "Finalizing...", the clicked button spins, and further
    // clicks are ignored until it lands.
    const [finalizing, setFinalizing] = useState<false | 'insert' | 'send'>(false)
    const finalizingRef = useRef(false)

    const startRecording = () => {
        if (voiceOwnerId() === CALL_VOICE_HOLDER) return
        acquireVoice(voiceHolderId, () => {
            // Stolen (another composer or a call took the mic): drop the
            // capture without releasing — the thief owns it now.
            voice.cancel()
            setRecording(false)
            recordingRef.current = false
        })
        setRecording(true)
        recordingRef.current = true
        void voice.start().then((result) => {
            if (result === 'mic-denied') {
                setRecording(false)
                recordingRef.current = false
                releaseVoice(voiceHolderId)
                // App owns the OS-permission explainer dialog.
                window.dispatchEvent(new CustomEvent('rowboat:permission-needed', { detail: { kind: 'microphone' } }))
            }
        })
    }

    const cancelRecording = () => {
        voice.cancel()
        setRecording(false)
        recordingRef.current = false
        releaseVoice(voiceHolderId)
    }

    /**
     * Stop capture and run the cleanup pass. Returns the Slack-ready text
     * ('' when nothing usable was heard, or the dictation was cancelled
     * mid-flight) with all recording state closed down.
     */
    const finishRecording = async (action: 'insert' | 'send'): Promise<string> => {
        // One shot: a second click/↵ while finalizing must not run twice.
        if (!recordingRef.current || finalizingRef.current || voice.state === 'submitting') return ''
        finalizingRef.current = true
        setFinalizing(action)
        let text = ''
        try {
            const raw = await voice.submit()
            // Capture is over — free the mic while the cleanup pass runs (a
            // recording started elsewhere must not kill this pending text).
            releaseVoice(voiceHolderId)
            // Cancelled (esc / steal) while the transcript was finalizing.
            if (!recordingRef.current) return ''
            if (raw) {
                text = await formatTranscript(raw)
                if (!recordingRef.current) text = ''
            }
        } finally {
            finalizingRef.current = false
            setFinalizing(false)
            setRecording(false)
            recordingRef.current = false
        }
        return text
    }

    /** Stop (■): the cleaned text goes INTO the box for review — never posts. */
    const stopRecording = async () => {
        const text = await finishRecording('insert')
        if (!text || !editor) return
        // Joins a typed draft in progress (same append rule as seeds).
        const current = composerMarkdown(editor)
        const next = current ? `${current}${/\s$/.test(current) ? '' : ' '}${text}` : text
        editor.commands.setContent(next)
        setDraft(composerMarkdown(editor))
        // The recording bar's close hasn't painted yet (the editor is still
        // display:none) — focus once it's visible again.
        requestAnimationFrame(() => editor.commands.focus('end'))
    }

    /** Send (↑): the cleaned text posts immediately, skipping the review stop. */
    const sendRecording = async () => {
        const text = await finishRecording('send')
        if (!text) return
        // A transcript has no pills: whatever it says is prose, never an address.
        const body = replaceShortcodes(text)
        if (!body) return
        try {
            const result = await onSend(body, agentOptionsFor(text))
            if (result !== 'keep') {
                setMemberOptions({})
                return
            }
        } catch {
            // The pane reported it; fall through, the words land in the box.
        }
        // Held (Auto's preview) or failed: the words land in the box rather
        // than vanish, for the person to confirm or retry.
        if (!editor) return
        editor.commands.setContent(text)
        setDraft(composerMarkdown(editor))
        requestAnimationFrame(() => editor.commands.focus('end'))
    }

    const stopRecordingRef = useRef(stopRecording)
    const sendRecordingRef = useRef(sendRecording)
    const cancelRecordingRef = useRef(cancelRecording)

    // ↵ stops and drops the text into the box, ⌘/Ctrl+↵ sends it straight
    // away (the composer's own "⌘↵ always sends" chord), esc discards —
    // document-level while recording.
    useEffect(() => {
        if (!recording) return
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
                e.preventDefault()
                if (e.metaKey || e.ctrlKey) void sendRecordingRef.current()
                else void stopRecordingRef.current()
            } else if (e.key === 'Escape') {
                e.preventDefault()
                cancelRecordingRef.current()
            }
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    }, [recording])

    // Unmounting mid-recording (space/thread switch) must not keep the mic:
    // drop the capture and free the ownership token.
    useEffect(() => () => {
        if (recordingRef.current) cancelRecordingRef.current()
    }, [])

    // The editor's keydown: popover navigation first (it must beat every
    // editor keymap), then the send keys. Formatting chords live in the
    // editor's own extensions. Returning true consumes the event.
    const handleEditorKeyDown = (view: EditorView, e: KeyboardEvent): boolean => {
        if (showChoices) {
            if (e.key === 'ArrowDown') {
                setChoiceIndex((i) => (i + 1) % choices.length)
                return true
            }
            if (e.key === 'ArrowUp') {
                setChoiceIndex((i) => (i - 1 + choices.length) % choices.length)
                return true
            }
            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                pickChoice(choices[Math.min(choiceIndex, choices.length - 1)])
                return true
            }
            if (e.key === 'Escape') {
                setChoicesDismissed(true)
                return true
            }
        }
        if (showCommands) {
            if (e.key === 'ArrowDown') {
                setCmdIndex((i) => (i + 1) % cmdCandidates.length)
                return true
            }
            if (e.key === 'ArrowUp') {
                setCmdIndex((i) => (i - 1 + cmdCandidates.length) % cmdCandidates.length)
                return true
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                const c = cmdCandidates[cmdIndex]
                if (c) pickCommand(c)
                return true
            }
            if (e.key === 'Escape') {
                setCmdDismissed(true)
                return true
            }
        }
        if (mention.onKeyDown(e)) return true
        if (showEmoji) {
            if (e.key === 'ArrowDown') {
                setEmojiIndex((i) => (i + 1) % emojiCandidates.length)
                return true
            }
            if (e.key === 'ArrowUp') {
                setEmojiIndex((i) => (i - 1 + emojiCandidates.length) % emojiCandidates.length)
                return true
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                const c = emojiCandidates[emojiIndex]
                if (c) pickEmoji(c)
                return true
            }
            if (e.key === 'Escape') {
                setEmojiDismissed(true)
                return true
            }
        }
        // Esc with nothing open above: the pane may have a notice to close.
        if (e.key === 'Escape') return onEscape ? onEscape() : false
        if (e.key !== 'Enter') return false
        // ⌘Enter always sends — even from inside a code fence.
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
            void send()
            return true
        }
        if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && editor) {
            // Shift+Enter continues a list — next item, or out of the list
            // from an empty one; a typed fence line (```) opens a code
            // block; elsewhere the default hard break applies.
            if (editor.isActive('listItem')) {
                const { $from } = editor.state.selection
                if ($from.parent.textContent === '') return editor.chain().focus().liftListItem('listItem').run()
                return editor.chain().focus().splitListItem('listItem').run()
            }
            return openFenceLine(editor)
        }
        if (!e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !view.composing) {
            // A typed fence line opens a code block (or, inside one, closes
            // it) rather than sending; inside a code fence Enter breaks the
            // line (the editor behavior); everywhere else it sends.
            if (editor && (openFenceLine(editor) || closeFenceLine(editor))) return true
            if (view.state.selection.$from.parent.type.name === 'codeBlock') return false
            void send()
            return true
        }
        return false
    }

    // The editor reads its callbacks through refs, re-pointed after every
    // render so the closures always see current state (the ref-mirror
    // pattern the notes editor uses).
    useEffect(() => {
        placeholderRef.current = placeholder
        onTypeRef.current = onType
        onDraftChangeRef.current = onDraftChange
        keydownRef.current = handleEditorKeyDown
        pasteRef.current = handleEditorPaste
        dropRef.current = editorDropGuard
        stopRecordingRef.current = stopRecording
        sendRecordingRef.current = sendRecording
        cancelRecordingRef.current = cancelRecording
    })
    // The placeholder is a decoration, drawn on the next transaction: a new
    // one (the inline view's reply target, 2026-12-05) redraws it now.
    useEffect(() => {
        if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr)
    }, [editor, placeholder])
    useEffect(() => {
        if (focusNonce && editor && !editor.isDestroyed) editor.commands.focus('end')
    }, [editor, focusNonce])

    return (
        <AgentPicksContext.Provider value={picks}>
        {above}
        <div className="spaces-composer-dock shrink-0">
            <div
                ref={setBox}
                className={cn('spaces-composer-frame relative border bg-background', asking && 'is-asking')}
                onDragEnter={onDragEnter}
                onDragOver={(e) => { if (refs && dragHasFiles(e)) e.preventDefault() }}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
            >
                {dragOver && (
                    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-foreground/40 bg-background/90 text-sm text-muted-foreground">
                        Drop to attach
                    </div>
                )}
                {recording && (
                    /* ── Recording bar (the assistant composer's, verbatim) ── */
                    <div className="flex items-center gap-3 px-4 py-3">
                        <button
                            type="button"
                            onClick={cancelRecording}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            aria-label="Cancel recording"
                        >
                            <XIcon className="h-4 w-4" />
                        </button>
                        <div className="flex min-w-0 flex-1 flex-col gap-1 overflow-hidden">
                            <VoiceWaveform audioLevelsRef={voice.audioLevelsRef} />
                            <div
                                className={cn(
                                    'min-h-5 truncate text-sm leading-5',
                                    voice.interimText.trim() ? 'text-foreground' : 'text-muted-foreground',
                                )}
                            >
                                {voice.interimText.trim() || (finalizing || voice.state === 'submitting' ? 'Finalizing...' : 'Listening...')}
                            </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                                size="icon"
                                onClick={() => void stopRecording()}
                                disabled={!!finalizing || voice.state === 'submitting'}
                                aria-label="Stop recording"
                                title="Stop — the text lands in the box to review (↵)"
                                className="h-7 w-7 shrink-0 rounded-full bg-muted text-foreground transition-all hover:bg-muted/80 disabled:text-muted-foreground"
                            >
                                {finalizing === 'insert' ? (
                                    <LoaderIcon className="h-4 w-4 animate-spin" />
                                ) : (
                                    <Square className="h-3 w-3 fill-current" />
                                )}
                            </Button>
                            <Button
                                size="icon"
                                onClick={() => void sendRecording()}
                                disabled={!!finalizing || voice.state === 'submitting'}
                                aria-label="Stop and send"
                                title="Send it straight away (⌘↵)"
                                className={cn(
                                    'h-7 w-7 shrink-0 rounded-full transition-all',
                                    !(finalizing || voice.state === 'submitting')
                                        ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                                        : 'bg-muted text-muted-foreground',
                                )}
                            >
                                {finalizing === 'send' ? (
                                    <LoaderIcon className="h-4 w-4 animate-spin" />
                                ) : (
                                    <ArrowUp className="h-4 w-4" />
                                )}
                            </Button>
                        </div>
                    </div>
                )}
                {/* The composer body stays mounted while recording — the TipTap doc
                    keeps the typed draft — it just hides behind the bar above. */}
                <div className={cn(recording && 'hidden')}>
                    {showCommands && (
                        <div className="absolute bottom-full left-0 right-0 z-20 mb-1.5 overflow-hidden rounded-2xl border-none bg-popover p-1.5 shadow-[var(--rowboat-shadow)]">
                            {cmdCandidates.map((c, i) => (
                                <button
                                    key={c.name}
                                    type="button"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => pickCommand(c)}
                                    className={cn('flex w-full items-baseline gap-2.5 rounded-lg px-3 py-2 text-left', i === cmdIndex ? 'bg-accent' : 'hover:bg-accent/60')}
                                >
                                    <span className="shrink-0 font-mono text-sm font-medium">/{c.name}</span>
                                    {c.args && <span className="shrink-0 font-mono text-xs text-muted-foreground">{c.args}</span>}
                                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.hint}</span>
                                </button>
                            ))}
                            <div className="px-3 pb-1 pt-1.5 text-[11px] text-muted-foreground/80">↑↓ · ↵ or ⇥ to pick · esc</div>
                        </div>
                    )}
                    {showChoices && (
                        <div role="listbox" aria-label={`/${activeCommand!.name}`} className="absolute bottom-full left-0 right-0 z-20 mb-1.5 max-h-80 overflow-y-auto rounded-2xl border-none bg-popover p-1.5 shadow-[var(--rowboat-shadow)]">
                            {choices.map((c, i) => (
                                <div key={c.key}>
                                    {c.section && c.section !== choices[i - 1]?.section && (
                                        <div className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{c.section}</div>
                                    )}
                                    <button
                                        type="button"
                                        role="option"
                                        aria-selected={i === choiceIndex}
                                        aria-disabled={c.disabled || undefined}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onMouseEnter={() => setChoiceIndex(i)}
                                        onClick={() => pickChoice(c)}
                                        className={cn('flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left', i === choiceIndex ? 'bg-accent' : 'hover:bg-accent/60', c.disabled && 'text-muted-foreground')}
                                    >
                                        {c.icon && <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{c.icon}</span>}
                                        <span className="min-w-0 flex-1 truncate text-sm">{c.label}</span>
                                        {c.detail && <span className="shrink-0 text-xs text-muted-foreground">{c.detail}</span>}
                                    </button>
                                </div>
                            ))}
                            <div className="px-3 pb-1 pt-1.5 text-[11px] text-muted-foreground/80">↑↓ · ↵ to pick · esc</div>
                        </div>
                    )}
                    {!showCommands && !showChoices && activeCommand && !showMentions && (
                        <div className="absolute bottom-full left-0 right-0 z-20 mb-1.5 rounded-2xl border-none bg-popover px-3 py-2 text-xs text-muted-foreground shadow-[var(--rowboat-shadow)]">
                            <span className="font-mono text-sm font-medium text-foreground">/{activeCommand.name}</span>
                            {activeCommand.args && <span className="font-mono text-sm"> {activeCommand.args}</span>} — {activeCommand.hint} · ↵ to run
                        </div>
                    )}
                    {showEmoji && (
                        <div className="absolute bottom-full left-2 z-20 mb-1 w-64 overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-md">
                            {emojiCandidates.map((c, i) => (
                                <button
                                    key={c.n}
                                    type="button"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => pickEmoji(c)}
                                    className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-left', i === emojiIndex ? 'bg-accent' : 'hover:bg-accent/60')}
                                >
                                    <span className="text-base leading-none">{c.e}</span>
                                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">:{c.n}:</span>
                                </button>
                            ))}
                            <div className="px-2 pb-0.5 pt-1 text-[10.5px] text-muted-foreground/80">↑↓ · ↵ or ⇥ to pick · esc</div>
                        </div>
                    )}
                    {/* Portalled, so the recording guard is explicit — the
                        `hidden` wrapper above can't reach it. */}
                    {!recording && mention.show && (
                        <MentionMenu anchor={box} candidates={mention.candidates} index={mention.index} onPick={mention.pick} />
                    )}
                    {LOCAL_RUNTIME && (
                        <div className="spaces-collapse" data-open={asking}>
                            <div inert={!asking}>
                                <div className="spaces-ask-hint">
                                    <Sparkles className="size-3.5 shrink-0" />
                                    <span className="min-w-0 truncate">{askHint}</span>
                                </div>
                            </div>
                        </div>
                    )}
                    {/* The formatting bar rides the top edge, collapsed until
                        "Aa" opens it; the editor's own shortcuts work either way.
                        Collapsed, it is inert — out of the tab order. */}
                    <div className="spaces-collapse" data-open={formattingOpen}>
                        <div inert={!formattingOpen}>
                            <RichFormattingToolbar editor={editor} className="spaces-formatting" />
                        </div>
                    </div>
                    {(attachments.length > 0 || secrets.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2">
                            <DraftSecretChips secrets={secrets} readers={secretReaders(draft)} names={memberNames} onRemove={(gone) => setSecrets((all) => all.filter((x) => x !== gone))} />
                            {attachments.map((a) => (
                                <span
                                    key={a.id}
                                    title={a.status === 'error' ? a.error : `${a.name} · ${formatBytes(a.size)}`}
                                    className={cn(
                                        'inline-flex max-w-56 items-center gap-1.5 rounded-lg border px-2 py-1 text-xs',
                                        a.status === 'error' ? 'border-red-300 text-red-600 dark:border-red-800 dark:text-red-400' : 'border-border text-foreground/90',
                                    )}
                                >
                                    {a.status === 'uploading' ? (
                                        <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
                                    ) : refs && a.hash && isImageMime(a.mime) ? (
                                        <img src={blobAppUrl({ orgId: refs.orgId, spaceId: refs.spaceId }, a.hash, { thumb: 64 })} alt="" className="size-5 shrink-0 rounded object-cover" />
                                    ) : (
                                        <FileText className="size-3 shrink-0 text-muted-foreground" />
                                    )}
                                    <span className="truncate">{a.name}</span>
                                    <span className="shrink-0 text-[10px] text-muted-foreground">{a.status === 'uploading' ? 'uploading…' : a.status === 'error' ? 'failed' : formatBytes(a.size)}</span>
                                    <button
                                        type="button"
                                        onClick={() => removeAttachment(a.id)}
                                        aria-label={`Remove ${a.name}`}
                                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                                    >
                                        <XIcon className="size-3" />
                                    </button>
                                </span>
                            ))}
                        </div>
                    )}
                    {/* The rich input. What you see is what sends — the doc
                        serializes back to wire markdown on every update. */}
                    <EditorContent editor={editor} className="space-composer" />
                    <div className="spaces-compose-actions flex flex-wrap items-center gap-1 px-2 pb-2 pt-1.5">
                        {refs && (
                            <input
                                ref={fileInputRef}
                                type="file"
                                multiple
                                className="hidden"
                                onChange={(e) => {
                                    addFiles(Array.from(e.target.files ?? []))
                                    e.target.value = ''
                                }}
                            />
                        )}
                        {/* Spaces redesign (2026-10-21): attach and poll share one
                            "+" menu instead of two bare icons. Paste and drop
                            still attach without it. */}
                        {(refs || onCreatePoll) && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        aria-label="Add"
                                        className="spaces-plus inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
                                    >
                                        <Plus className="size-[17px]" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent side="top" align="start" sideOffset={6} className="w-60 p-1.5">
                                    {refs && (
                                        <DropdownMenuItem onSelect={() => fileInputRef.current?.click()} className="items-start">
                                            <Paperclip className="mt-0.5" />
                                            <span className="flex flex-col">
                                                <span>Attach files</span>
                                                <span className="text-xs text-muted-foreground">or drop them anywhere</span>
                                            </span>
                                        </DropdownMenuItem>
                                    )}
                                    {refs && (
                                        <DropdownMenuItem onSelect={() => setSecretOpen(true)} className="items-start">
                                            <KeyRound className="mt-0.5" />
                                            <span className="flex flex-col">
                                                <span>Add a secret</span>
                                                <span className="text-xs text-muted-foreground">only the people and agents you mention see it</span>
                                            </span>
                                        </DropdownMenuItem>
                                    )}
                                    {onCreatePoll && (
                                        <DropdownMenuItem onSelect={onCreatePoll}>
                                            <BarChart3 />
                                            <span>Create a poll</span>
                                            <DropdownMenuShortcut className="tracking-normal">/poll</DropdownMenuShortcut>
                                        </DropdownMenuItem>
                                    )}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                        <Tooltip delayDuration={400}>
                            <TooltipTrigger asChild>
                                <button
                                    type="button"
                                    aria-label="Formatting"
                                    aria-pressed={formattingOpen}
                                    // Keep the editor focused (and its selection alive) through the click.
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={toggleFormatting}
                                    className={cn(
                                        'inline-flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-muted hover:text-foreground',
                                        formattingOpen ? 'bg-muted text-foreground' : 'text-muted-foreground',
                                    )}
                                >
                                    <Type className="size-4" />
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="top">Formatting</TooltipContent>
                        </Tooltip>
                        {LOCAL_RUNTIME && (
                            <>
                                <span className="mx-1 h-4 w-px shrink-0 bg-border" />
                                <Tooltip delayDuration={400}>
                                    <TooltipTrigger asChild>
                                        <button
                                            type="button"
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={insertRowboatChip}
                                            aria-pressed={mentioned}
                                            className={cn('spaces-ask-chip', mentioned && 'is-on')}
                                        >
                                            <Sparkles className="size-3.5 shrink-0" />
                                            <span>Ask Rowboat</span>
                                        </button>
                                    </TooltipTrigger>
                                    <TooltipContent side="top">Ask your Rowboat — or type @rowboat</TooltipContent>
                                </Tooltip>
                            </>
                        )}
                        {autoRoute && (
                            <>
                                <button
                                    type="button"
                                    onClick={autoRoute.onToggle}
                                    aria-pressed={autoRoute.mode !== 'off'}
                                    title={autoRoute.mode !== 'off'
                                        ? 'Auto on: Jev decides at send time whether this is a new message or a reply to an open thread. Click to turn off'
                                        : 'Auto: let Jev decide whether this is a new message or a reply to an open thread'}
                                    className={cn(
                                        'flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                                        autoRoute.mode !== 'off' ? 'bg-secondary text-foreground hover:bg-secondary/70' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                                    )}
                                >
                                    <Route className="size-3.5 shrink-0" />
                                    <span>Auto</span>
                                </button>
                                {autoRoute.mode !== 'off' && (
                                    /* The mode pill cycles, like the permission pill beside @rowboat. */
                                    <button
                                        type="button"
                                        onClick={() => autoRoute.onModeChange(autoRoute.mode === 'preview' ? 'post' : 'preview')}
                                        title={autoRoute.mode === 'preview'
                                            ? 'Preview: a reply opens its thread with the text staged for you to send. Click to post replies straight away'
                                            : 'Post: a reply is sent to its thread straight away. Click to preview replies in the thread first'}
                                        className="flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                        {autoRoute.mode === 'preview' ? <Eye className="size-3.5 shrink-0" /> : <Send className="size-3.5 shrink-0" />}
                                        <span>{autoRoute.mode === 'preview' ? 'Preview' : 'Post'}</span>
                                    </button>
                                )}
                            </>
                        )}
                        <AddSecretDialog open={secretOpen} onOpenChange={setSecretOpen} readers={secretReaders(draft)} names={memberNames}
                            onAdd={(added) => setSecrets((all) => [...all.filter((x) => x.name !== added.name), added])} />
                        {mentioned && (
                            <>
                                <span className="mx-0.5 h-4 w-px bg-border" />
                                <span className="text-[11px] text-muted-foreground">runs as your Rowboat</span>
                                <ModelSelector value={model} onChange={setModel} defaultOption={{ label: 'Assistant model' }} effortSelectable />
                                <button
                                    type="button"
                                    onClick={() => setPermissionMode((m) => (m === 'auto' ? 'manual' : 'auto'))}
                                    title={permissionMode === 'auto' ? 'Auto-permission on — click for manual approval prompts' : 'Manual approval prompts — click for auto-permission'}
                                    className={cn(
                                        'flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                                        permissionMode === 'auto' ? 'bg-secondary text-foreground hover:bg-secondary/70' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                                    )}
                                >
                                    <ShieldCheck className="size-3.5 shrink-0" />
                                    <span>{permissionMode === 'auto' ? 'Auto' : 'Manual'}</span>
                                </button>
                                <SearchMenu
                                    searchAvailable
                                    searchEnabled={searchEnabled}
                                    onSearchEnabledChange={setSearchEnabled}
                                />
                                {codeModeAvailable && (
                                    <button
                                        type="button"
                                        onClick={() => setCodeMode((m) => (m ? null : 'claude'))}
                                        aria-pressed={!!codeMode}
                                        title={codeMode ? 'Terminal on (Claude Code) — click to turn off' : 'Let it use the terminal / code tools'}
                                        className={cn(
                                            'flex h-7 shrink-0 items-center rounded-full border px-1.5 transition-colors',
                                            codeMode ? 'bg-secondary text-foreground border-transparent hover:bg-secondary/70' : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
                                        )}
                                    >
                                        <Terminal className="size-4 shrink-0" />
                                        {codeMode && <span className="ml-1.5 text-xs font-medium">Terminal</span>}
                                    </button>
                                )}
                            </>
                        )}
                        <div className="flex-1" />
                        {onSchedule && (draft.trim() || hasDoneAttachment) && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        title="Send later"
                                        disabled={busy || uploading}
                                        className="inline-flex size-8 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                                    >
                                        <Clock className="size-4" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    {schedulePresets().map((p) => (
                                        <DropdownMenuItem key={p.label} onClick={() => void scheduleDraft(p.at)}>
                                            {p.label}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                        {voiceAvailable && (
                            <button
                                type="button"
                                onClick={startRecording}
                                aria-label="Voice input"
                                title="Voice input"
                                className="inline-flex size-8 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                                <Mic className="size-4" />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => void send()}
                            disabled={!canSend}
                            aria-label="Send"
                            title={uploading ? 'Waiting for uploads…' : 'Send (↵ · Shift+↵ for a new line)'}
                            className={cn(
                                'spaces-send inline-flex size-8 items-center justify-center rounded-lg',
                                // Spaces redesign (2026-10-21): muted until there is something to send, then filled.
                                canSend ? 'bg-foreground text-background hover:bg-foreground/90' : 'bg-muted text-muted-foreground',
                            )}
                        >
                            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
                        </button>
                    </div>
                </div>
            </div>
        </div>
        </AgentPicksContext.Provider>
    )
}
