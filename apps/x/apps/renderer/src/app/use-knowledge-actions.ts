import { useCallback, useState } from 'react'
import * as React from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { DEFAULT_BASE_CONFIG } from '@/components/bases-view'
import * as analytics from '@/lib/analytics'
import { sayFailed } from '@/lib/say-failed'
import { ensureMarkdownExtension, normalizeWikiPath, splitWikiFragment, toKnowledgePath, wikiLabel } from '@/lib/wiki-links'
import { BASES_DEFAULT_TAB_PATH, FOLDER_BASE_CONFIGS, WORKSPACE_ROOT, untitledBaseName } from '@/app/files'
import { collectDirPaths, type useKnowledgeTree } from '@/app/use-knowledge-tree'
import type { useFileEditor } from '@/app/use-file-editor'
import type { ViewState } from '@/app/view-state'
import { useNoteIndex } from '@/lib/note-index-store'
import { movedPath } from '@/lib/note-actions'

// What the Brain's menus and its tree do (moved out of App.tsx, 2026-12-12,
// "splitting App.tsx" step 2): new notes, folders, Google Docs and decks,
// rename, delete, copy path and reveal; opening a folder from the tree; wiki
// links; and showing a new voice or meeting note. They navigate, so the hook
// is called after App's navigation functions, and it acts on the tree's and
// the editor's state through their hooks' results.

type ActionsArgs = {
  knowledgeTree: Pick<ReturnType<typeof useKnowledgeTree>,
    'tree' | 'setTree' | 'expandedPaths' | 'setExpandedPaths' | 'loadDirectory' | 'knowledgeFiles' | 'recentWikiFiles'>
  editor: Pick<ReturnType<typeof useFileEditor>,
    'setBaseConfigByPath' | 'reloadMarkdownFileIntoEditor' | 'moveEditorState' | 'dropEditorState'>
  selectedPath: string | null
  selectedPathRef: RefObject<string | null>
  setSelectedPath: (path: string | null) => void
  navigateToFile: (path: string) => void
  navigateToView: (view: ViewState) => Promise<void>
  openProjects: (path?: string) => void
  isFullScreenChat: boolean
  setIsRightPaneMaximized: Dispatch<SetStateAction<boolean>>
  workspaceRoot: string
}

export function useKnowledgeActions({
  knowledgeTree, editor, selectedPath, selectedPathRef, setSelectedPath,
  navigateToFile, navigateToView, openProjects, isFullScreenChat, setIsRightPaneMaximized, workspaceRoot,
}: ActionsArgs) {
  const { tree, setTree, expandedPaths, setExpandedPaths, loadDirectory, knowledgeFiles, recentWikiFiles } = knowledgeTree
  const { setBaseConfigByPath, reloadMarkdownFileIntoEditor, moveEditorState, dropEditorState } = editor
  const [googleDocPickerOpen, setGoogleDocPickerOpen] = useState(false)
  const [googleDocPickerTargetFolder, setGoogleDocPickerTargetFolder] = useState('knowledge')
  const [newPresentationOpen, setNewPresentationOpen] = useState(false)
  const [newPresentationTargetFolder, setNewPresentationTargetFolder] = useState('knowledge')

  const toggleExpand = (path: string, kind: 'file' | 'dir') => {
    if (kind === 'file') {
      navigateToFile(path)
      return
    }

    // Top-level knowledge folders open as a bases view with folder filter
    const parts = path.split('/')
    if (parts.length === 2 && parts[0] === 'knowledge') {
      const folderName = parts[1]
      const folderCfg = FOLDER_BASE_CONFIGS[folderName]
      setBaseConfigByPath((prev) => ({
        ...prev,
        [BASES_DEFAULT_TAB_PATH]: {
          ...DEFAULT_BASE_CONFIG,
          name: folderName,
          filters: [{ category: 'folder', value: folderName }],
          ...(folderCfg && {
            visibleColumns: folderCfg.visibleColumns,
            sort: folderCfg.sort,
          }),
        },
      }))
      if (isFullScreenChat) setIsRightPaneMaximized(false)
      void navigateToView({ type: 'file', path: BASES_DEFAULT_TAB_PATH })
      return
    }

    const newExpanded = new Set(expandedPaths)
    if (newExpanded.has(path)) {
      newExpanded.delete(path)
    } else {
      newExpanded.add(path)
    }
    setExpandedPaths(newExpanded)
  }

  const knowledgeActions = React.useMemo(() => ({
    createNote: async (parentPath: string = 'knowledge') => {
      try {
        let index = 0
        let name = untitledBaseName
        let fullPath = `${parentPath}/${name}.md`
        while (index < 1000) {
          const exists = await window.ipc.invoke('workspace:exists', { path: fullPath })
          if (!exists.exists) break
          index += 1
          name = `${untitledBaseName}-${index}`
          fullPath = `${parentPath}/${name}.md`
        }
        await window.ipc.invoke('workspace:writeFile', {
          path: fullPath,
          data: `# ${name}\n\n`,
          opts: { encoding: 'utf8' }
        })
        analytics.noteCreated()
        setExpandedPaths(prev => new Set([...prev, parentPath]))
        navigateToFile(fullPath)
      } catch (err) {
        console.error('Failed to create note:', err)
        throw err
      }
    },
    addGoogleDoc: (parentPath: string = 'knowledge') => {
      setGoogleDocPickerTargetFolder(parentPath)
      setGoogleDocPickerOpen(true)
    },
    createPresentation: (parentPath: string = 'knowledge') => {
      setNewPresentationTargetFolder(parentPath)
      setNewPresentationOpen(true)
    },
    createFolder: async (parentPath: string = 'knowledge'): Promise<string> => {
      try {
        let index = 1
        let name = 'New folder'
        let fullPath = `${parentPath}/${name}`
        while (index < 1000) {
          const exists = await window.ipc.invoke('workspace:exists', { path: fullPath })
          if (!exists.exists) break
          index += 1
          name = `New folder ${index}`
          fullPath = `${parentPath}/${name}`
        }
        await window.ipc.invoke('workspace:mkdir', {
          path: fullPath,
          recursive: true
        })
        setExpandedPaths(prev => new Set([...prev, parentPath]))
        return fullPath
      } catch (err) {
        console.error('Failed to create folder:', err)
        throw err
      }
    },
    openGraph: () => {
      // From chat-only landing state, open graph directly in full knowledge view.
      if (isFullScreenChat) setIsRightPaneMaximized(false)
      void navigateToView({ type: 'graph' })
    },
    openBases: () => {
      if (isFullScreenChat) setIsRightPaneMaximized(false)
      void navigateToView({ type: 'file', path: BASES_DEFAULT_TAB_PATH })
    },
    openWorkspaceAt: (path?: string) => {
      if (isFullScreenChat) setIsRightPaneMaximized(false)
      openProjects(path)
    },
    openKnowledgeView: () => {
      // Open in the middle pane without touching the chat sidebar — leave it
      // open or closed exactly as the user had it (matches Email/Meetings).
      void navigateToView({ type: 'knowledge-view' })
    },
    createWorkspace: async (name: string): Promise<string> => {
      const trimmed = name.trim()
      if (!trimmed) throw new Error('Name is required')
      if (trimmed.includes('/')) throw new Error('Name cannot contain "/"')
      const rootExists = await window.ipc.invoke('workspace:exists', { path: WORKSPACE_ROOT })
      if (!rootExists.exists) {
        await window.ipc.invoke('workspace:mkdir', { path: WORKSPACE_ROOT, recursive: true })
      }
      const target = `${WORKSPACE_ROOT}/${trimmed}`
      const exists = await window.ipc.invoke('workspace:exists', { path: target })
      if (exists.exists) {
        throw new Error(`A project named "${trimmed}" already exists`)
      }
      await window.ipc.invoke('workspace:mkdir', { path: target, recursive: true })
      await window.ipc.invoke('codeProject:add', { path: target })
      return target
    },
    expandAll: () => setExpandedPaths(new Set(collectDirPaths(tree))),
    collapseAll: () => setExpandedPaths(new Set()),
    rename: async (oldPath: string, newName: string, isDir: boolean) => {
      try {
        const parts = oldPath.split('/')
        // For files, ensure .md extension
        const finalName = isDir ? newName : (newName.endsWith('.md') ? newName : `${newName}.md`)
        parts[parts.length - 1] = finalName
        const newPath = parts.join('/')
        await window.ipc.invoke('workspace:rename', { from: oldPath, to: newPath })
        moveEditorState(oldPath, newPath, isDir)
        if (selectedPath === oldPath) setSelectedPath(newPath)
      } catch (err) {
        console.error('Failed to rename:', err)
        throw err
      }
    },
    // Move a note into another folder, keeping its name (2026-12-23, sprint B6:
    // ⌘K's Move and `m`). workspace:rename rewrites the links to it elsewhere.
    move: async (oldPath: string, folder: string): Promise<string> => {
      const newPath = movedPath(oldPath, folder)
      if (newPath === oldPath) return oldPath
      const exists = await window.ipc.invoke('workspace:exists', { path: newPath })
      if (exists.exists) throw new Error(`There is already a note named “${oldPath.split('/').pop()?.replace(/\.md$/i, '')}” there.`)
      await window.ipc.invoke('workspace:rename', { from: oldPath, to: newPath })
      moveEditorState(oldPath, newPath, false)
      if (selectedPath === oldPath) setSelectedPath(newPath)
      setExpandedPaths(prev => new Set([...prev, folder]))
      return newPath
    },
    remove: async (path: string) => {
      try {
        await window.ipc.invoke('workspace:remove', { path, opts: { trash: true } })
        dropEditorState(path)
        // If the deleted file is on screen, clear it (falls back to chat).
        if (selectedPath === path) {
          setSelectedPath(null)
        }
      } catch (err) {
        console.error('Failed to remove:', err)
        throw err
      }
    },
    copyPath: (path: string) => {
      const fullPath = workspaceRoot ? `${workspaceRoot}/${path}` : path
      navigator.clipboard.writeText(fullPath).catch(() => {
        const textarea = document.createElement('textarea')
        textarea.value = fullPath
        document.body.appendChild(textarea)
        textarea.select()
        document.execCommand('copy')
        document.body.removeChild(textarea)
      })
    },
    revealInFileManager: (path: string, isDir: boolean) => {
      const channel = isDir ? 'shell:openPath' : 'shell:showItemInFolder'
      void window.ipc.invoke(channel, { path }).catch((err) => {
        console.error('Failed to open in file manager:', err)
      })
    },
  }), [moveEditorState, dropEditorState, tree, selectedPath, workspaceRoot, setSelectedPath, navigateToFile, navigateToView, openProjects, isFullScreenChat, setExpandedPaths, setIsRightPaneMaximized])

  // Handler for when a voice note is created/updated
  const handleVoiceNoteCreated = useCallback(async (notePath: string) => {
    // Refresh the tree to show the new file/folder
    const newTree = await loadDirectory()
    setTree(newTree)

    // Expand parent directories to show the file
    const parts = notePath.split('/')
    const parentPaths: string[] = []
    for (let i = 1; i < parts.length; i++) {
      parentPaths.push(parts.slice(0, i).join('/'))
    }
    setExpandedPaths(prev => {
      const newSet = new Set(prev)
      parentPaths.forEach(p => newSet.add(p))
      return newSet
    })

    // If the note is already on screen (e.g. second call after transcription),
    // force a content reload instead of re-navigating.
    if (selectedPathRef.current === notePath) {
      try {
        await reloadMarkdownFileIntoEditor(notePath)
      } catch {
        // File read failed — ignore
      }
      return
    }

    // First call — open the file
    navigateToFile(notePath)
  }, [loadDirectory, navigateToFile, reloadMarkdownFileIntoEditor, selectedPathRef, setExpandedPaths, setTree])

  const resolveWikiFilePath = useCallback((wikiPath: string) => {
    const normalized = normalizeWikiPath(wikiPath)
    const { path: basePath } = splitWikiFragment(normalized)
    if (!basePath) return null

    const targetPath = ensureMarkdownExtension(basePath)
    const targetKey = targetPath.toLowerCase()
    const exactMatch = knowledgeFiles.find((filePath) => normalizeWikiPath(filePath).toLowerCase() === targetKey)
    if (exactMatch) return toKnowledgePath(exactMatch)

    if (!basePath.includes('/')) {
      const targetBaseName = targetPath.split('/').pop()?.toLowerCase()
      const basenameMatches = knowledgeFiles.filter((filePath) => {
        const normalizedFile = normalizeWikiPath(filePath)
        return normalizedFile.split('/').pop()?.toLowerCase() === targetBaseName
      })
      if (basenameMatches.length === 1) return toKnowledgePath(basenameMatches[0])
    }

    return toKnowledgePath(basePath)
  }, [knowledgeFiles])

  const ensureWikiFile = useCallback(async (wikiPath: string) => {
    const resolvedPath = resolveWikiFilePath(wikiPath)
    if (!resolvedPath) return null
    try {
      const exists = await window.ipc.invoke('workspace:exists', { path: resolvedPath })
      if (!exists.exists) {
        const title = wikiLabel(wikiPath) || 'New Note'
        await window.ipc.invoke('workspace:writeFile', {
          path: resolvedPath,
          data: `# ${title}\n\n`,
          opts: { encoding: 'utf8', mkdirp: true },
        })
      }
      return resolvedPath
    } catch (err) {
      sayFailed('Could not create the linked note', err)
      return null
    }
  }, [resolveWikiFilePath])

  const openWikiLink = useCallback(async (wikiPath: string) => {
    const { path: basePath } = splitWikiFragment(normalizeWikiPath(wikiPath))
    if (!basePath) return
    const resolvedPath = await ensureWikiFile(wikiPath)
    if (resolvedPath) {
      navigateToFile(resolvedPath)
    }
  }, [ensureWikiFile, navigateToFile])

  const { notes: indexedNotes } = useNoteIndex()
  const wikiLinkConfig = React.useMemo(() => ({
    files: knowledgeFiles,
    recent: recentWikiFiles,
    notes: indexedNotes,
    onOpen: (path: string) => {
      void openWikiLink(path)
    },
    onCreate: (path: string) => {
      void ensureWikiFile(path)
    },
  }), [knowledgeFiles, recentWikiFiles, indexedNotes, openWikiLink, ensureWikiFile])

  return {
    toggleExpand, knowledgeActions, handleVoiceNoteCreated, wikiLinkConfig,
    googleDocPickerOpen, setGoogleDocPickerOpen, googleDocPickerTargetFolder,
    newPresentationOpen, setNewPresentationOpen, newPresentationTargetFolder,
  }
}
