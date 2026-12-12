import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { Mention, PromptInputMessage } from '@/components/ai-elements/prompt-input'
import type { ModelSelection, PermissionMode, StagedAttachment } from '@/components/chat-input-with-mentions'
import type { useChatTabs } from '@/app/use-chat-tabs'

// The Home composer (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 6):
// where its next send goes (a to-do, a step, a comment, a reply to a chat, or
// a new chat in the sidebar), its model selection, the code lane a to-do can
// run in, and the hand-off of a chat send once the fresh tab is in place.

// Where the Home composer's next send goes — set by the list's ＋/reply
// affordances, shown as a destination chip. Null = plain assistant chat.
export type HomeComposeTarget =
  | { kind: 'todo'; prefill?: string }
  | { kind: 'sub'; parentKey: string; parentText: string; prefill?: string }
  | { kind: 'comment'; key: string; itemText: string; quote?: string }
  | { kind: 'chatReply'; sessionId: string; title: string; quote?: string }

type HomeComposerArgs = {
  /** A chat send opens a fresh chat in the sidebar first (useChatPlacement). */
  handleNewChatTabInSidebar: (selection?: ModelSelection | null) => void
  /** Then sends through the composer's submit (App's handlePromptSubmit, late-bound). */
  handlePromptSubmitRef: RefObject<((message: PromptInputMessage, mentions?: Mention[], stagedAttachments?: StagedAttachment[], searchEnabled?: boolean, codeMode?: 'claude' | 'codex', permissionMode?: PermissionMode) => Promise<void>) | null>
  tabs: Pick<ReturnType<typeof useChatTabs>, 'activeChatTabIdRef' | 'chatIdForTab' | 'selectionByTabRef'>
}

export function useHomeComposer({ handleNewChatTabInSidebar, handlePromptSubmitRef, tabs }: HomeComposerArgs) {
  const { activeChatTabIdRef, chatIdForTab, selectionByTabRef } = tabs

  // Home composer → a fresh dock chat. Same settle-then-flush dance as the
  // palette: the fresh tab's null runId must be visible to handlePromptSubmit
  // before the message goes out. Model/effort picked on the Home composer are
  // copied onto the fresh tab at flush time.
  // The Home composer's selection (model + effort as one value) — handed to
  // todo:* calls and onto the chat tab a home submit turns into.
  const homeSelectionRef = useRef<ModelSelection | null>(null)
  // Destination chip: when set, the Home composer writes to the to-do list
  // instead of the chat. Entered via the list's ＋ affordances, announced by
  // the chip + tint, cleared on send/Escape/✕.
  const [homeComposeTarget, setHomeComposeTarget] = useState<HomeComposeTarget | null>(null)
  const [homeComposerFocusSignal, setHomeComposerFocusSignal] = useState(0)
  const [homeComposerPreset, setHomeComposerPreset] = useState<string | undefined>(undefined)
  // Code dispatch from Home (the Helm): an optional repo lane for the to-do
  // being composed. Picking a lane makes the item a real code session
  // (worktree by default) before its first turn — see todo:addItem `code`.
  const [homeCodeProjects, setHomeCodeProjects] = useState<{ id: string; name: string; path: string }[]>([])
  const [homeCodeProject, setHomeCodeProject] = useState<{ id: string; name: string; path: string } | null>(null)
  const [homeCodeIsolation, setHomeCodeIsolation] = useState<'worktree' | 'in-repo'>('worktree')
  const homeCodeProjectRef = useRef(homeCodeProject)
  useEffect(() => { homeCodeProjectRef.current = homeCodeProject }, [homeCodeProject])
  const homeCodeIsolationRef = useRef(homeCodeIsolation)
  useEffect(() => { homeCodeIsolationRef.current = homeCodeIsolation }, [homeCodeIsolation])
  const [homeDefaultProjectId, setHomeDefaultProjectId] = useState<string | null>(null)
  useEffect(() => {
    if (homeComposeTarget?.kind !== 'todo') return
    let cancelled = false
    void Promise.all([
      window.ipc.invoke('codeProject:list', null),
      window.ipc.invoke('codeMode:getConfig', null).catch(() => null),
    ]).then(([list, config]) => {
      if (cancelled) return
      const projects = list.projects.map((p) => ({ id: p.project.id, name: p.project.name, path: p.project.path }))
      // The default repo (explicit, or the only one registered) leads the
      // lane row — one click, and it's the same repo voice dispatch uses.
      const defaultId = config?.defaultProjectId ?? (projects.length === 1 ? projects[0].id : null)
      setHomeDefaultProjectId(defaultId)
      setHomeCodeProjects(defaultId
        ? [...projects.filter((p) => p.id === defaultId), ...projects.filter((p) => p.id !== defaultId)]
        : projects)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [homeComposeTarget?.kind])
  useEffect(() => {
    // The lane lives and dies with the destination chip.
    if (!homeComposeTarget) {
      // Moved as it was (the React Compiler lint never checked it in App.tsx,
      // 2026-12-12): resetting the lane during render instead would change when it clears.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHomeCodeProject(null)
      setHomeCodeIsolation('worktree')
    }
  }, [homeComposeTarget])
  const composeTodoOnHome = useCallback((target: HomeComposeTarget) => {
    setHomeComposeTarget(target)
    if ((target.kind === 'todo' || target.kind === 'sub') && target.prefill) {
      // Mid-thought handoff from an inline row — carry the typed text along.
      setHomeComposerPreset(target.prefill.endsWith(' ') ? target.prefill : `${target.prefill} `)
    }
    setHomeComposerFocusSignal((n) => n + 1)
  }, [])
  // Declared before the submit below that reads it (it followed it in App.tsx,
  // which the React Compiler lint never checked; 2026-12-12). Its sync effect
  // still runs after the lane's and before the hand-off's.
  const homeComposeTargetRef = useRef(homeComposeTarget)
  useEffect(() => { homeComposeTargetRef.current = homeComposeTarget }, [homeComposeTarget])
  const [pendingHomeSubmit, setPendingHomeSubmit] = useState<{
    message: PromptInputMessage
    mentions?: Mention[]
    attachments: StagedAttachment[]
    searchEnabled?: boolean
    codeMode?: 'claude' | 'codex'
    permissionMode?: PermissionMode
  } | null>(null)

  const handleHomeComposerSubmit = useCallback((
    message: PromptInputMessage,
    mentions?: Mention[],
    stagedAttachments: StagedAttachment[] = [],
    searchEnabled?: boolean,
    codeMode?: 'claude' | 'codex',
    permissionMode?: PermissionMode,
  ) => {
    const text = message.text?.trim() ?? ''
    if (!text && stagedAttachments.length === 0) return
    // Destination chip set → this is a to-do (or a step), not a chat. The
    // composer's attachments become links on the line; its model selection
    // rides along for the run when the item is delegated.
    const target = homeComposeTargetRef.current
    if (target) {
      if (!text) return
      const attachments = stagedAttachments.length > 0
        ? stagedAttachments.map((a) => ({ path: a.path, name: a.filename }))
        : undefined
      // The full selection — model plus its paired reasoning effort —
      // rides todo:* into the runner, matching chat.
      const model = homeSelectionRef.current
        ? { provider: homeSelectionRef.current.provider, model: homeSelectionRef.current.model, effort: homeSelectionRef.current.effort }
        : undefined
      if (target.kind === 'comment') {
        void window.ipc.invoke('todo:comment', { key: target.key, message: text, attachments, model, permissionMode })
      } else if (target.kind === 'chatReply') {
        void window.ipc.invoke('todo:chatReply', { sessionId: target.sessionId, message: text, attachments, model, permissionMode })
      } else if (target.kind === 'sub') {
        void window.ipc.invoke('todo:addSubItem', { parentKey: target.parentKey, text, run: /(^|\s)@rowboat\b/i.test(text), attachments, model, permissionMode })
      } else {
        // A picked code lane is delegation intent as explicit as @rowboat —
        // the item runs immediately in its repo.
        const codeProject = homeCodeProjectRef.current
        const code = codeProject
          ? { projectId: codeProject.id, agent: codeMode, isolation: homeCodeIsolationRef.current }
          : undefined
        void window.ipc.invoke('todo:addItem', { text, run: /(^|\s)@rowboat\b/i.test(text) || !!code, attachments, model, permissionMode, code })
      }
      setHomeComposeTarget(null)
      return
    }
    // Chat mode has NO routing rules: mentions here just address the
    // assistant. Tasks are born via the chip, the list, or by asking.
    handleNewChatTabInSidebar(homeSelectionRef.current)
    setPendingHomeSubmit({ message, mentions, attachments: stagedAttachments, searchEnabled, codeMode, permissionMode })
  }, [handleNewChatTabInSidebar])

  useEffect(() => {
    if (!pendingHomeSubmit) return
    const tabId = activeChatTabIdRef.current
    if (homeSelectionRef.current) selectionByTabRef.current.set(chatIdForTab(tabId), homeSelectionRef.current)
    void handlePromptSubmitRef.current?.(
      pendingHomeSubmit.message,
      pendingHomeSubmit.mentions,
      pendingHomeSubmit.attachments,
      pendingHomeSubmit.searchEnabled,
      pendingHomeSubmit.codeMode,
      pendingHomeSubmit.permissionMode,
    )
    // The hand-off clears itself once sent. It is an effect so the send waits for the
    // fresh tab's render (see above); moved as it was.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingHomeSubmit(null)
  }, [pendingHomeSubmit, activeChatTabIdRef, chatIdForTab, selectionByTabRef, handlePromptSubmitRef])

  return {
    homeSelectionRef, homeComposeTarget, setHomeComposeTarget, homeComposerFocusSignal, setHomeComposerFocusSignal,
    homeComposerPreset, setHomeComposerPreset, homeCodeProjects, homeCodeProject, setHomeCodeProject,
    homeCodeIsolation, setHomeCodeIsolation, homeDefaultProjectId, composeTodoOnHome, handleHomeComposerSubmit,
  }
}
