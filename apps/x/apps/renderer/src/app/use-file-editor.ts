import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { type BaseConfig, DEFAULT_BASE_CONFIG } from '@/components/bases-view'
import type { ConfirmOptions } from '@/components/kit/confirm-dialog'
import { toast } from '@/components/kit/toast'
import {
  readFileAfterExternalChangesSettle,
  reloadCleanActiveMarkdownAfterExternalChange,
} from '@/lib/active-markdown-external-change'
import * as analytics from '@/lib/analytics'
import { joinFrontmatter, splitFrontmatter } from '@/lib/frontmatter'
import { mergeFrontmatter, mergeLines } from '@/lib/note-merge'
import { type NoteOnDisk, saveNote } from '@/lib/save-note'
import { sayFailed } from '@/lib/say-failed'
import { isMac } from '@/lib/shortcuts'
import { useDebounce } from '@/hooks/use-debounce'
import {
  BASES_DEFAULT_TAB_PATH, getBaseName, getHeadingTitle, isUntitledPlaceholderName,
  rewriteWikiLinksForRenamedFileInMarkdown, sanitizeHeadingForFilename,
} from '@/app/files'
import type { WorkspaceChangeEvent } from '@/app/knowledge-tree-updates'
import type { Page, ViewState } from '@/app/view-state'

// The open file's editor (moved out of App.tsx, 2026-12-12, "splitting App.tsx"
// step 2): loading the selected file, the editor's per-file content and baselines,
// auto-save (and the untitled note's rename to its heading), reloading after a
// change on disk, Google Doc sync, version history, the Bases configs, image
// upload and ⌘Z routing. It also owns the workspace watcher, which reloads the
// tree and the background tasks and keeps the open file and its tabs in step.

type MarkdownHistoryHandlers = { undo: () => boolean; redo: () => boolean }

type EditorArgs = {
  selectedPath: string | null
  /** The latest selected path, for async guards (App keeps it; this hook syncs it). */
  selectedPathRef: RefObject<string | null>
  setSelectedPath: (path: string | null) => void
  setPage: Dispatch<SetStateAction<Page>>
  setOpenFilePaths: Dispatch<SetStateAction<string[]>>
  /** Back/forward history: an auto-rename rewrites the file's entries. */
  setHistory: (next: { back: ViewState[]; forward: ViewState[] }) => void
  historyRef: RefObject<{ back: ViewState[]; forward: ViewState[] }>
  confirm: (options: ConfirmOptions) => Promise<boolean>
  /** The tree's follower (useKnowledgeTree): the watcher hands it every event, and it updates only
   * the branch an event under knowledge/ or bases/ touches (2026-12-22, sprint B2). */
  applyWorkspaceChange: (event: WorkspaceChangeEvent) => void
  /** The background tasks' loaders (useBackgroundTasks): the watcher reloads them when their files change. */
  loadBackgroundTasks: () => Promise<void>
  loadBgTaskSummaries: () => Promise<void>
}

export function useFileEditor({
  selectedPath, selectedPathRef, setSelectedPath, setPage, setOpenFilePaths, setHistory, historyRef, confirm,
  applyWorkspaceChange, loadBackgroundTasks, loadBgTaskSummaries,
}: EditorArgs) {
  const [, setFileContent] = useState<string>('')
  const [editorContent, setEditorContent] = useState<string>('')
  const editorContentRef = useRef<string>('')
  const [editorContentByPath, setEditorContentByPath] = useState<Record<string, string>>({})
  const editorContentByPathRef = useRef<Map<string, string>>(new Map())
  const [baseConfigByPath, setBaseConfigByPath] = useState<Record<string, BaseConfig>>({})
  const editorPathRef = useRef<string | null>(null)
  const fileLoadRequestIdRef = useRef(0)
  const initialContentByPathRef = useRef<Map<string, string>>(new Map())
  const documentRevisionByPathRef = useRef<Map<string, number>>(new Map())
  const externalChangeRevisionByPathRef = useRef<Map<string, number>>(new Map())
  const untitledRenameReadyPathsRef = useRef<Set<string>>(new Set())

  // Auto-save state
  const [isSaving, setIsSaving] = useState(false)
  const [lastSaved, setLastSaved] = useState<Date | null>(null)
  const [googleDocSyncDirection, setGoogleDocSyncDirection] = useState<'up' | 'down' | null>(null)
  const debouncedContent = useDebounce(editorContent, 500)
  const initialContentRef = useRef<string>('')
  const renameInProgressRef = useRef(false)

  // Frontmatter state: store raw frontmatter per file path
  const frontmatterByPathRef = useRef<Map<string, string | null>>(new Map())
  // Each note's file as this editor last read or wrote it: what its text was
  // edited from. Kept when the watcher drops a note's cache, since an edit from
  // it may still be waiting to save.
  const noteOnDiskByPathRef = useRef<Map<string, NoteOnDisk>>(new Map())
  // Note saves run one at a time. Two at once would each merge with the other.
  const lastSaveRef = useRef<Promise<unknown>>(Promise.resolve())

  // Version history state
  const [versionHistoryPath, setVersionHistoryPath] = useState<string | null>(null)
  const [viewingHistoricalVersion, setViewingHistoricalVersion] = useState<{
    oid: string
    content: string
  } | null>(null)

  // Undo/redo handlers of the (single) mounted markdown editor.
  const fileHistoryHandlersRef = useRef<MarkdownHistoryHandlers | null>(null)
  // Bumped when a file's content is reloaded from disk behind the editor's
  // back — remounts the editor session (clears undo history) for that path.
  const [editorSessionByPath, setEditorSessionByPath] = useState<Record<string, number>>({})

  // Keep selectedPathRef in sync for async guards
  useEffect(() => {
    selectedPathRef.current = selectedPath
    if (!selectedPath) {
      editorPathRef.current = null
    }
  }, [selectedPath, selectedPathRef])

  const setEditorCacheForPath = useCallback((path: string, content: string) => {
    editorContentByPathRef.current.set(path, content)
    setEditorContentByPath((prev) => {
      if (prev[path] === content) return prev
      return { ...prev, [path]: content }
    })
  }, [])

  const bumpDocumentRevisionForPath = useCallback((path: string) => {
    const revisions = documentRevisionByPathRef.current
    revisions.set(path, (revisions.get(path) ?? 0) + 1)
  }, [])

  const setInitialContentForPath = useCallback((path: string, content: string) => {
    initialContentByPathRef.current.set(path, content)
    bumpDocumentRevisionForPath(path)
  }, [bumpDocumentRevisionForPath])

  const deleteInitialContentForPath = useCallback((path: string) => {
    initialContentByPathRef.current.delete(path)
    bumpDocumentRevisionForPath(path)
  }, [bumpDocumentRevisionForPath])

  const removeEditorCacheForPath = useCallback((path: string) => {
    editorContentByPathRef.current.delete(path)
    setEditorContentByPath((prev) => {
      if (!(path in prev)) return prev
      const next = { ...prev }
      delete next[path]
      return next
    })
  }, [])

  const queueSave = useCallback(<T,>(save: () => Promise<T>): Promise<T> => {
    const run = lastSaveRef.current.then(save)
    lastSaveRef.current = run.catch(() => {})
    return run
  }, [])

  /**
   * Save a note's body with its frontmatter, and take in whatever someone else
   * wrote to the file meanwhile. Only call inside queueSave. `previousPath` is
   * the open note's path when this save is also renaming it.
   */
  const writeNote = useCallback(async (path: string, body: string, previousPath = path) => {
    const onDisk = noteOnDiskByPathRef.current.get(path)
    if (!onDisk) throw new Error('The note has not loaded yet')
    const frontmatter = frontmatterByPathRef.current.get(path) ?? null
    const data = joinFrontmatter(frontmatter, body)
    const saved = await saveNote(path, data, onDisk)
    noteOnDiskByPathRef.current.set(path, saved)
    const isOpen = selectedPathRef.current === path || selectedPathRef.current === previousPath
    let savedBody = body
    if (saved.data !== data) {
      const merged = splitFrontmatter(saved.data)
      savedBody = merged.body
      frontmatterByPathRef.current.set(path, mergeFrontmatter(frontmatter, frontmatterByPathRef.current.get(path) ?? null, merged.raw))
      const live = editorContentByPathRef.current.get(path)
      if (live !== undefined) {
        // The user may have typed on while the save ran.
        const next = mergeLines(body, live, savedBody)
        // At once: a key pressed before the editor shows the merged lines would
        // hand back text without them, and the next save would delete them.
        flushSync(() => {
          setEditorCacheForPath(path, next)
          if (isOpen && editorPathRef.current === path) {
            editorContentRef.current = next
            setEditorContent(next)
          }
        })
      }
    }
    setInitialContentForPath(path, savedBody)
    if (isOpen) {
      initialContentRef.current = savedBody
      setLastSaved(new Date()) // Also re-renders the properties when only they merged.
    }
  }, [selectedPathRef, setEditorCacheForPath, setInitialContentForPath])

  const reloadMarkdownFileIntoEditor = useCallback(async (path: string) => {
    const result = await window.ipc.invoke('workspace:readFile', { path, encoding: 'utf8' })
    const { raw: fm, body } = splitFrontmatter(result.data)
    noteOnDiskByPathRef.current.set(path, { data: result.data, etag: result.etag })
    frontmatterByPathRef.current.set(path, fm)
    setFileContent(result.data)
    setEditorContent(body)
    setEditorCacheForPath(path, body)
    editorContentRef.current = body
    editorPathRef.current = path
    setInitialContentForPath(path, body)
    initialContentRef.current = body
    setLastSaved(new Date())
    setEditorSessionByPath((prev) => ({ ...prev, [path]: (prev[path] ?? 0) + 1 }))
  }, [setEditorCacheForPath, setInitialContentForPath])

  const handleEditorChange = useCallback((path: string, markdown: string) => {
    setEditorCacheForPath(path, markdown)
    const nextSelectedPath = selectedPathRef.current
    if (nextSelectedPath !== path) {
      return
    }
    // Avoid clobbering editorPath during rapid transitions (e.g. autosave rename) where refs may lag a tick.
    if (!editorPathRef.current || (nextSelectedPath && editorPathRef.current === nextSelectedPath)) {
      editorPathRef.current = nextSelectedPath
    }
    editorContentRef.current = markdown
    setEditorContent(markdown)
  }, [selectedPathRef, setEditorCacheForPath])

  const syncGoogleDocDown = useCallback(async (targetPath?: string) => {
    const path = targetPath ?? selectedPathRef.current
    if (!path || !path.startsWith('knowledge/') || !path.endsWith('.md')) return

    setGoogleDocSyncDirection('down')
    try {
      await window.ipc.invoke('google-docs:refreshSnapshot', { path })
      await reloadMarkdownFileIntoEditor(path)
      toast.success('Pulled latest Google Doc')
    } catch (err) {
      console.error('Failed to sync Google Doc down:', err)
      toast.error(err instanceof Error ? err.message : 'Failed to pull Google Doc')
    } finally {
      setGoogleDocSyncDirection(null)
    }
  }, [reloadMarkdownFileIntoEditor, selectedPathRef])

  const syncGoogleDocUp = useCallback(async (targetPath?: string) => {
    const path = targetPath ?? selectedPathRef.current
    if (!path || !path.startsWith('knowledge/') || !path.endsWith('.md')) return

    const body = editorContentByPathRef.current.get(path) ?? editorContentRef.current
    const markdown = joinFrontmatter(frontmatterByPathRef.current.get(path) ?? null, body)
    setGoogleDocSyncDirection('up')
    try {
      let result = await window.ipc.invoke('google-docs:sync', { path, markdown })
      if (result.conflict) {
        // The kit's confirm (2026-12-10): it was the operating system's pop-up.
        const overwrite = await confirm({
          title: 'Overwrite the Google Doc?',
          description: 'It changed since your last sync. Overwrite it with your local version, or cancel to keep the remote copy (Sync down pulls it first).',
          confirmLabel: 'Overwrite',
          destructive: true,
        })
        if (!overwrite) {
          toast.info('Sync up cancelled — remote Google Doc is unchanged')
          return
        }
        result = await window.ipc.invoke('google-docs:sync', { path, markdown, force: true })
      }
      if (!result.synced) {
        throw new Error(result.error || 'This note is not linked to a Google Doc.')
      }
      await reloadMarkdownFileIntoEditor(path)
      toast.success('Pushed changes to Google Doc')
    } catch (err) {
      console.error('Failed to sync Google Doc up:', err)
      toast.error(err instanceof Error ? err.message : 'Failed to push Google Doc')
    } finally {
      setGoogleDocSyncDirection(null)
    }
  }, [reloadMarkdownFileIntoEditor, confirm, selectedPathRef])

  // Listen to workspace change events
  useEffect(() => {
    const cleanup = window.ipc.on('workspace:didChange', async (event) => {
      applyWorkspaceChange(event)

      const changedPath = event.type === 'changed' ? event.path : null
      const changedPaths = (event.type === 'bulkChanged' ? event.paths : []) ?? []
      const eventPaths = (() => {
        if (event.type === 'changed') return [event.path]
        if (event.type === 'bulkChanged') return event.paths ?? []
        if (event.type === 'moved') return [event.from, event.to]
        if (event.type === 'created' || event.type === 'deleted') return [event.path]
        return []
      })()
      const selectedPathAtEvent = selectedPathRef.current
      if (event.type === 'moved') {
        const movedPath = (path: string) => path === event.from || path.startsWith(`${event.from}/`)
          ? event.to + path.slice(event.from.length) : path
        setOpenFilePaths((prev) => [...new Set(prev.map(movedPath))])
        if (selectedPathAtEvent && selectedPathAtEvent.startsWith(`${event.from}/`)) setSelectedPath(movedPath(selectedPathAtEvent))
      } else if (event.type === 'deleted') {
        setOpenFilePaths((prev) => prev.filter((path) => path !== event.path && !path.startsWith(`${event.path}/`)))
        if (selectedPathAtEvent && (selectedPathAtEvent === event.path || selectedPathAtEvent.startsWith(`${event.path}/`))) {
          // The open file went away: Brain, where it was (unless the page has already moved on).
          setPage((prev) => (prev?.kind === 'file' ? { kind: 'section', section: 'knowledge' } : prev))
        }
      }

      // Initial hydration owns its read until editorPath/baseline are ready.
      // Record every Markdown event so that loader can detect an in-flight
      // stale snapshot and repeat the read instead of losing this notification.
      for (const path of new Set(eventPaths)) {
        if (!path.endsWith('.md')) continue
        const revisions = externalChangeRevisionByPathRef.current
        revisions.set(path, (revisions.get(path) ?? 0) + 1)
      }

      // Reload background tasks if agent-schedule.json changed
      if (
        changedPath === 'config/agent-schedule.json'
        || changedPaths.includes('config/agent-schedule.json')
      ) {
        loadBackgroundTasks()
      }

      // Reload bg-task summaries if anything under bg-tasks/ changed
      if (
        eventPaths.some((p) => p === 'bg-tasks' || p.startsWith('bg-tasks/'))
      ) {
        loadBgTaskSummaries()
      }

      // Invalidate cached content for files changed outside the active editor.
      // This prevents stale backlinks after rename-rewrite passes touch many files.
      for (const path of eventPaths) {
        if (!path.endsWith('.md')) continue
        if (selectedPathAtEvent && path === selectedPathAtEvent) continue
        removeEditorCacheForPath(path)
        deleteInitialContentForPath(path)
      }

      // Keep selection stable if a file is moved externally.
      if (
        event.type === 'moved'
        && selectedPathAtEvent
        && event.from === selectedPathAtEvent
      ) {
        setSelectedPath(event.to)
      }

      // Reload current file if it was changed externally
      if (!selectedPathAtEvent) return
      const pathToReload = selectedPathAtEvent

      const isCurrentFileChanged =
        changedPath === pathToReload || changedPaths.includes(pathToReload)

      if (isCurrentFileChanged) {
        let etag = ''
        await reloadCleanActiveMarkdownAfterExternalChange({
          path: pathToReload,
          getSelectedPath: () => selectedPathRef.current,
          getEditorPath: () => editorPathRef.current,
          getEditorContent: () => editorContentRef.current,
          getBaseline: () => initialContentByPathRef.current.get(pathToReload),
          getDocumentRevision: () => documentRevisionByPathRef.current.get(pathToReload) ?? 0,
          invalidateCache: () => {
            removeEditorCacheForPath(pathToReload)
          },
          beginRequest: () => (fileLoadRequestIdRef.current += 1),
          isCurrentRequest: (requestId) => fileLoadRequestIdRef.current === requestId,
          readFile: async () => {
            const result = await window.ipc.invoke('workspace:readFile', { path: pathToReload })
            etag = result.etag
            return result
          },
          getDiskEditorContent: (data) => splitFrontmatter(data).body,
          applyReload: (data) => {
            setFileContent(data)
            const { raw: fm, body } = splitFrontmatter(data)
            noteOnDiskByPathRef.current.set(pathToReload, { data, etag })
            frontmatterByPathRef.current.set(pathToReload, fm)
            setEditorContent(body)
            setEditorCacheForPath(pathToReload, body)
            editorContentRef.current = body
            editorPathRef.current = pathToReload
            setInitialContentForPath(pathToReload, body)
            initialContentRef.current = body
          },
          applyUnchangedReload: (data) => {
            setFileContent(data)
            const { raw: fm, body } = splitFrontmatter(data)
            noteOnDiskByPathRef.current.set(pathToReload, { data, etag })
            frontmatterByPathRef.current.set(pathToReload, fm)
            setEditorCacheForPath(pathToReload, body)
            setInitialContentForPath(pathToReload, body)
            initialContentRef.current = body
          },
          onReadError: (error) => console.error('Failed to reload externally changed file:', error),
        })
      }
    })
    return cleanup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteInitialContentForPath, applyWorkspaceChange, removeEditorCacheForPath, setEditorCacheForPath, setInitialContentForPath])

  // Load file content when selected
  useEffect(() => {
    const requestId = (fileLoadRequestIdRef.current += 1)
    if (!selectedPath) {
      setFileContent('')
      setEditorContent('')
      editorContentRef.current = ''
      initialContentRef.current = ''
      setLastSaved(null)
      return
    }
    if (selectedPath === BASES_DEFAULT_TAB_PATH) {
      // Virtual default base — no file to load, use DEFAULT_BASE_CONFIG
      if (!baseConfigByPath[selectedPath]) {
        setBaseConfigByPath((prev) => ({ ...prev, [selectedPath]: { ...DEFAULT_BASE_CONFIG } }))
      }
      return
    }
    if (selectedPath.endsWith('.base')) {
      // Load base config from file only if not already cached
      if (!baseConfigByPath[selectedPath]) {
        window.ipc.invoke('workspace:readFile', { path: selectedPath, encoding: 'utf8' })
          .then((result: { data: string }) => {
            try {
              const parsed = JSON.parse(result.data) as BaseConfig
              setBaseConfigByPath((prev) => ({ ...prev, [selectedPath]: parsed }))
            } catch {
              setBaseConfigByPath((prev) => ({ ...prev, [selectedPath]: { ...DEFAULT_BASE_CONFIG } }))
            }
          })
          .catch(() => {
            setBaseConfigByPath((prev) => ({ ...prev, [selectedPath]: { ...DEFAULT_BASE_CONFIG } }))
          })
      }
      return
    }
    if (selectedPath.endsWith('.md')) {
      const cachedContent = editorContentByPathRef.current.get(selectedPath)
      const hasBaseline = initialContentByPathRef.current.has(selectedPath)
      // Only trust cache after we've loaded/saved this file at least once.
      // This avoids a first-open race where an early empty editor update can poison the cache.
      if (cachedContent !== undefined && hasBaseline) {
        setFileContent(cachedContent)
        setEditorContent(cachedContent)
        editorContentRef.current = cachedContent
        editorPathRef.current = selectedPath
        initialContentRef.current = initialContentByPathRef.current.get(selectedPath) ?? cachedContent
        return
      }
    }
    const pathToLoad = selectedPath
    // Only the markdown editor still consumes fileContent. Every other viewer
    // (media + UnsupportedFileViewer) self-loads, so skip the generic UTF-8
    // loader to avoid double-fetching and to avoid slurping binary bytes.
    if (!pathToLoad.endsWith('.md')) {
      setFileContent('')
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        // For .md files (from the knowledge tree), skip stat and read directly.
        // For other file types, stat first to check if it's a file vs directory.
        const isKnownFile = pathToLoad.endsWith('.md')
        if (!isKnownFile) {
          const stat = await window.ipc.invoke('workspace:stat', { path: pathToLoad })
          if (cancelled || fileLoadRequestIdRef.current !== requestId || selectedPathRef.current !== pathToLoad) return
          if (stat.kind !== 'file') {
            setFileContent('')
            setEditorContent('')
            editorContentRef.current = ''
            initialContentRef.current = ''
            return
          }
        }
        const result = await readFileAfterExternalChangesSettle({
          getExternalRevision: () => externalChangeRevisionByPathRef.current.get(pathToLoad) ?? 0,
          isCurrent: () => (
            !cancelled
            && fileLoadRequestIdRef.current === requestId
            && selectedPathRef.current === pathToLoad
          ),
          readFile: () => window.ipc.invoke('workspace:readFile', { path: pathToLoad }),
        })
        if (!result) return
        setFileContent(result.data)
        const { raw: fm, body } = splitFrontmatter(result.data)
        const normalizeForCompare = (s: string) => s.split('\n').map(line => line.trimEnd()).join('\n').trim()
        const isSameEditorFile = editorPathRef.current === pathToLoad
        const knownBaseline = initialContentByPathRef.current.get(pathToLoad)
        const hasKnownBaseline = knownBaseline !== undefined
        const hasUnsavedEdits =
          hasKnownBaseline
          && normalizeForCompare(editorContentRef.current) !== normalizeForCompare(knownBaseline)
        const shouldPreserveActiveDraft = isSameEditorFile && hasUnsavedEdits
        if (!shouldPreserveActiveDraft) {
          frontmatterByPathRef.current.set(pathToLoad, fm)
          setEditorContent(body)
          if (pathToLoad.endsWith('.md')) {
            setEditorCacheForPath(pathToLoad, body)
          }
          editorContentRef.current = body
          editorPathRef.current = pathToLoad
          setInitialContentForPath(pathToLoad, body)
          initialContentRef.current = body
          noteOnDiskByPathRef.current.set(pathToLoad, { data: result.data, etag: result.etag })
          setLastSaved(null)
        } else {
          // Still update the editor's path so subsequent autosaves write to the correct file.
          editorPathRef.current = pathToLoad
        }
      } catch (err) {
        console.error('Failed to load file:', err)
        if (!cancelled && fileLoadRequestIdRef.current === requestId && selectedPathRef.current === pathToLoad) {
          setFileContent('')
          setEditorContent('')
          editorContentRef.current = ''
          initialContentRef.current = ''
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selectedPath, selectedPathRef, setEditorCacheForPath, setInitialContentForPath])

  // Auto-save when content changes
  useEffect(() => {
    const pathAtStart = editorPathRef.current
    if (!pathAtStart || !pathAtStart.endsWith('.md')) return

    const baseline = initialContentByPathRef.current.get(pathAtStart) ?? initialContentRef.current
    if (debouncedContent === baseline) return
    if (!debouncedContent) return
    if (selectedPathRef.current === pathAtStart && debouncedContent !== editorContentRef.current) return

    const saveFile = async () => {
      // The save before this one may have merged lines into the note, so take
      // its text as it is now, not as it was when this save was queued.
      const body = editorContentByPathRef.current.get(pathAtStart) ?? debouncedContent
      if (!body) return
      // Deleted here while an edit waited: don't bring it back.
      if (!noteOnDiskByPathRef.current.has(pathAtStart) && selectedPathRef.current !== pathAtStart) return
      if (body === initialContentByPathRef.current.get(pathAtStart) && !untitledRenameReadyPathsRef.current.has(pathAtStart)) return
      const wasActiveAtStart = selectedPathRef.current === pathAtStart
      if (wasActiveAtStart) setIsSaving(true)
      let pathToSave = pathAtStart
      let bodyToSave = body
      let renamedFrom: string | null = null
      let renamedTo: string | null = null
      try {
        // Only rename the currently active file (avoids renaming/jumping while user switches rapidly)
        if (
          wasActiveAtStart &&
          selectedPathRef.current === pathAtStart &&
          !renameInProgressRef.current &&
          pathAtStart.startsWith('knowledge/')
        ) {
          const currentBase = getBaseName(pathAtStart)
          if (isUntitledPlaceholderName(currentBase)) {
            const headingTitle = getHeadingTitle(body)
            const desiredName = headingTitle ? sanitizeHeadingForFilename(headingTitle) : null
            const shouldAutoRename = untitledRenameReadyPathsRef.current.has(pathAtStart)
            if (shouldAutoRename && desiredName && desiredName !== currentBase) {
              const parentDir = pathAtStart.split('/').slice(0, -1).join('/')
              let targetPath = `${parentDir}/${desiredName}.md`
              if (targetPath !== pathAtStart) {
                let suffix = 1
                while (true) {
                  const exists = await window.ipc.invoke('workspace:exists', { path: targetPath })
                  if (!exists.exists) break
                  targetPath = `${parentDir}/${desiredName}-${suffix}.md`
                  suffix += 1
                }
                renameInProgressRef.current = true
                await window.ipc.invoke('workspace:rename', { from: pathAtStart, to: targetPath })
                pathToSave = targetPath
                bodyToSave = rewriteWikiLinksForRenamedFileInMarkdown(
                  body,
                  pathAtStart,
                  targetPath
                )
                renamedFrom = pathAtStart
                renamedTo = targetPath
                editorPathRef.current = targetPath
                untitledRenameReadyPathsRef.current.delete(pathAtStart)
                // Migrate frontmatter entry
                const fmEntry = frontmatterByPathRef.current.get(pathAtStart)
                frontmatterByPathRef.current.delete(pathAtStart)
                frontmatterByPathRef.current.set(targetPath, fmEntry ?? null)
                const onDisk = noteOnDiskByPathRef.current.get(pathAtStart)
                noteOnDiskByPathRef.current.delete(pathAtStart)
                if (onDisk) noteOnDiskByPathRef.current.set(targetPath, onDisk)
                deleteInitialContentForPath(pathAtStart)
                const cachedContent = editorContentByPathRef.current.get(pathAtStart)
                if (cachedContent !== undefined) {
                  const rewrittenCachedContent = rewriteWikiLinksForRenamedFileInMarkdown(
                    cachedContent,
                    pathAtStart,
                    targetPath
                  )
                  editorContentByPathRef.current.delete(pathAtStart)
                  editorContentByPathRef.current.set(targetPath, rewrittenCachedContent)
                  setEditorContentByPath((prev) => {
                    const oldContent = prev[pathAtStart]
                    if (oldContent === undefined) return prev
                    const next = { ...prev }
                    delete next[pathAtStart]
                    next[targetPath] = rewriteWikiLinksForRenamedFileInMarkdown(
                      oldContent,
                      pathAtStart,
                      targetPath
                    )
                    return next
                  })
                }
                if (selectedPathRef.current === pathAtStart) {
                  editorContentRef.current = bodyToSave
                  setEditorContent(bodyToSave)
                }
              }
            }
          }
        }
        await writeNote(pathToSave, bodyToSave, pathAtStart)
        analytics.noteEdited(pathToSave)

        // If we renamed the active file, update state/history AFTER the write completes so the editor
        // doesn't reload stale on-disk content mid-typing (which can drop the latest character).
        if (renamedFrom && renamedTo) {
          const fromPath = renamedFrom
          const toPath = renamedTo
          const replaceRenamedPath = (stack: ViewState[]) =>
            stack.map((v) => (v.type === 'file' && v.path === fromPath ? ({ type: 'file', path: toPath } satisfies ViewState) : v))
          setHistory({
            back: replaceRenamedPath(historyRef.current.back),
            forward: replaceRenamedPath(historyRef.current.forward),
          })

          if (selectedPathRef.current === fromPath) {
            setSelectedPath(toPath)
          }
        }
      } catch (err) {
        sayFailed('Could not save the note', err)
      } finally {
        renameInProgressRef.current = false
        if (wasActiveAtStart && (selectedPathRef.current === pathAtStart || selectedPathRef.current === pathToSave)) {
          setIsSaving(false)
        }
      }
    }
    void queueSave(saveFile)
  }, [debouncedContent, deleteInitialContentForPath, historyRef, queueSave, selectedPathRef, setHistory, setSelectedPath, writeNote])

  // Close version history panel when switching files
  useEffect(() => {
    if (versionHistoryPath && selectedPath !== versionHistoryPath) {
      setVersionHistoryPath(null)
      setViewingHistoricalVersion(null)
    }
  }, [selectedPath, versionHistoryPath])

  const saveTabMarkdown = useCallback(async (paths: string[]) => {
    for (const path of paths) {
      if (!path.endsWith('.md')) continue
      await queueSave(async () => {
        const content = editorContentByPathRef.current.get(path)
        const baseline = initialContentByPathRef.current.get(path)
        if (content === undefined || baseline === undefined || content === baseline) return
        await writeNote(path, content)
      })
    }
  }, [queueSave, writeNote])

  // The note's properties save at once, with whatever its body holds.
  const saveFrontmatter = useCallback(async (path: string, raw: string | null) => {
    frontmatterByPathRef.current.set(path, raw)
    bumpDocumentRevisionForPath(path) // A reload already reading must not put the old ones back.
    try {
      await queueSave(async () => {
        const body = editorContentByPathRef.current.get(path) ?? initialContentByPathRef.current.get(path)
        if (body === undefined) throw new Error('The note has not loaded yet')
        frontmatterByPathRef.current.set(path, raw) // A reload may have run while this waited.
        await writeNote(path, body)
      })
    } catch (err) {
      sayFailed('Could not save the note', err)
    }
  }, [bumpDocumentRevisionForPath, queueSave, writeNote])

  const handleBaseConfigChange = useCallback((path: string, config: BaseConfig) => {
    setBaseConfigByPath((prev) => ({ ...prev, [path]: config }))
  }, [])

  // Handle image upload for the markdown editor
  const handleImageUpload = useCallback(async (file: File): Promise<string | null> => {
    try {
      // Read file as data URL (includes mime type)
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = reject
        reader.readAsDataURL(file)
      })

      // Also save to .assets folder for persistence
      const timestamp = Date.now()
      const extension = file.name.split('.').pop() || 'png'
      const filename = `image-${timestamp}.${extension}`
      const assetsPath = 'knowledge/.assets'
      const imagePath = `${assetsPath}/${filename}`

      try {
        // Extract base64 data (remove data URL prefix)
        const base64Data = dataUrl.split(',')[1]
        await window.ipc.invoke('workspace:writeFile', {
          path: imagePath,
          data: base64Data,
          opts: { encoding: 'base64', mkdirp: true }
        })
      } catch (err) {
        // Best effort: the image still shows, from its data URL, and the note keeps it.
        console.error('Failed to save image to disk:', err)
      }

      // Return data URL for immediate display in editor
      return dataUrl
    } catch (error) {
      sayFailed('Could not add the image', error)
      return null
    }
  }, [])

  // Route undo/redo to the open markdown editor (prevents browser undo).
  // Exception (shortcuts): ⌘Z goes to the note's editor only while a note is open, and Ctrl+Y redoes off a Mac.
  useEffect(() => {
    const handleHistoryKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod || e.altKey) return

      const key = e.key.toLowerCase()
      const wantsUndo = key === 'z' && !e.shiftKey
      const wantsRedo = (key === 'z' && e.shiftKey) || (!isMac && key === 'y')
      if (!wantsUndo && !wantsRedo) return

      if (!selectedPath || !selectedPath.endsWith('.md')) return

      const target = e.target as EventTarget | null
      if (target instanceof HTMLElement) {
        const inTipTapEditor = Boolean(target.closest('.tiptap-editor'))
        const inOtherTextInput = (
          target instanceof HTMLInputElement
          || target instanceof HTMLTextAreaElement
          || target.isContentEditable
        ) && !inTipTapEditor
        if (inOtherTextInput) return
      }

      const handlers = fileHistoryHandlersRef.current
      if (!handlers) return

      e.preventDefault()
      e.stopPropagation()
      if (wantsUndo) {
        handlers.undo()
      } else {
        handlers.redo()
      }
    }

    document.addEventListener('keydown', handleHistoryKeyDown, true)
    return () => document.removeEventListener('keydown', handleHistoryKeyDown, true)
    // isMac is a module constant now (lib/shortcut), not a component value.
  }, [selectedPath])

  // A rename in the Brain carries the editor's state for the file with it: the
  // untitled-rename flag, the editor path, frontmatter, baseline and cached
  // content, with wiki links to it rewritten (moved out of knowledgeActions.rename,
  // 2026-12-12, "splitting App.tsx" step 2).
  const moveEditorState = useCallback((oldPath: string, newPath: string, isDir: boolean) => {
    untitledRenameReadyPathsRef.current.delete(oldPath)
    const rewriteForRename = (content: string) =>
      isDir ? content : rewriteWikiLinksForRenamedFileInMarkdown(content, oldPath, newPath)
    if (editorPathRef.current === oldPath) {
      editorPathRef.current = newPath
    }
    // Migrate frontmatter entry
    const fmEntry = frontmatterByPathRef.current.get(oldPath)
    if (fmEntry !== undefined) {
      frontmatterByPathRef.current.delete(oldPath)
      frontmatterByPathRef.current.set(newPath, fmEntry)
    }
    const onDisk = noteOnDiskByPathRef.current.get(oldPath)
    if (onDisk !== undefined) {
      noteOnDiskByPathRef.current.delete(oldPath)
      noteOnDiskByPathRef.current.set(newPath, onDisk)
    }
    const baseline = initialContentByPathRef.current.get(oldPath)
    if (baseline !== undefined) {
      deleteInitialContentForPath(oldPath)
      setInitialContentForPath(newPath, rewriteForRename(baseline))
    }
    const cachedContent = editorContentByPathRef.current.get(oldPath)
    if (cachedContent !== undefined) {
      const rewrittenCachedContent = rewriteForRename(cachedContent)
      editorContentByPathRef.current.delete(oldPath)
      editorContentByPathRef.current.set(newPath, rewrittenCachedContent)
      setEditorContentByPath(prev => {
        if (!(oldPath in prev)) return prev
        const next = { ...prev }
        delete next[oldPath]
        next[newPath] = rewriteForRename(cachedContent)
        return next
      })
    }
    if (selectedPath === oldPath) {
      const rewrittenEditorContent = rewriteForRename(editorContentRef.current)
      editorContentRef.current = rewrittenEditorContent
      setEditorContent(rewrittenEditorContent)
      initialContentRef.current = rewriteForRename(initialContentRef.current)
    }
  }, [deleteInitialContentForPath, selectedPath, setInitialContentForPath])

  // A deleted note's editor state goes with it (moved out of knowledgeActions.remove).
  const dropEditorState = useCallback((path: string) => {
    if (path.endsWith('.md')) {
      removeEditorCacheForPath(path)
      deleteInitialContentForPath(path)
      untitledRenameReadyPathsRef.current.delete(path)
      frontmatterByPathRef.current.delete(path)
      noteOnDiskByPathRef.current.delete(path)
    }
  }, [deleteInitialContentForPath, removeEditorCacheForPath])

  return {
    editorContent, editorContentByPath, editorContentRef, editorPathRef, frontmatterByPathRef,
    untitledRenameReadyPathsRef, fileHistoryHandlersRef, editorSessionByPath, saveFrontmatter,
    handleEditorChange, reloadMarkdownFileIntoEditor, isSaving, lastSaved, googleDocSyncDirection, syncGoogleDocDown, syncGoogleDocUp,
    versionHistoryPath, setVersionHistoryPath, viewingHistoricalVersion, setViewingHistoricalVersion,
    baseConfigByPath, setBaseConfigByPath, handleBaseConfigChange, saveTabMarkdown, handleImageUpload,
    moveEditorState, dropEditorState,
  }
}
