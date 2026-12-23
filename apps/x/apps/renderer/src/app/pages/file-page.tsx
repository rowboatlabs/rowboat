import type { Dispatch, RefObject, SetStateAction } from 'react'
import { DocumentFileViewer } from '@/components/document-file-viewer'
import { LiveNoteSidebar } from '@/components/live-note-sidebar'
import { MarkdownEditor, type MarkdownEditorHandle } from '@/components/markdown-editor'
import { NoteKeyboard, NoteReferencesPanel } from '@/components/note-references-panel'
import { stripKnowledgePrefix } from '@/lib/wiki-links'
import { isIndexedNote } from '@x/shared/dist/note-index.js'
import { PersistentViewerCache } from '@/components/persistent-viewer-cache'
import { VersionHistoryPanel } from '@/components/version-history-panel'
import * as analytics from '@/lib/analytics'
import { isCacheableViewerPath } from '@/lib/file-types'
import { joinFrontmatter, splitFrontmatter } from '@/lib/frontmatter'
import { sayFailed } from '@/lib/say-failed'
import { getBaseName, isUntitledPlaceholderName } from '@/app/files'
import type { useFileEditor } from '@/app/use-file-editor'
import type { useKnowledgeActions } from '@/app/use-knowledge-actions'

// The open file (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 7):
// a note in the markdown editor, with its live-note panel and version history,
// or any other file in its viewer. HTML and PDF stay mounted in a cache so they
// keep their scroll and page.

// A note's link to a Google Doc, read from its frontmatter.
type LinkedGoogleDocMeta = {
  id: string
  title: string
  url?: string
  syncedAt?: string
}

const parseLinkedGoogleDocFrontmatter = (raw: string | null | undefined): LinkedGoogleDocMeta | null => {
  if (!raw?.includes('google_doc:')) return null
  const doc: Partial<LinkedGoogleDocMeta> = {}
  let inGoogleDoc = false
  for (const line of raw.split('\n')) {
    if (line.trim() === '---') {
      inGoogleDoc = false
      continue
    }
    const topLevel = line.match(/^([A-Za-z_][\w-]*):\s*.*$/)
    if (topLevel) {
      inGoogleDoc = topLevel[1] === 'google_doc'
      continue
    }
    if (!inGoogleDoc) continue
    const nested = line.match(/^\s+([A-Za-z_][\w-]*):\s*(.*)$/)
    if (!nested) continue
    const key = nested[1] as keyof LinkedGoogleDocMeta
    if (!['id', 'title', 'url', 'syncedAt'].includes(key)) continue
    let value = nested[2].trim()
    try {
      value = JSON.parse(value)
    } catch {
      value = value.replace(/^['"]|['"]$/g, '')
    }
    doc[key] = value
  }
  return doc.id && doc.title ? doc as LinkedGoogleDocMeta : null
}

type Editor = ReturnType<typeof useFileEditor>
type WikiLinkConfig = ReturnType<typeof useKnowledgeActions>['wikiLinkConfig']

type FilePageProps = {
  selectedPath: string
  editor: Editor
  wikiLinkConfig: WikiLinkConfig
  markdownEditorRef: RefObject<MarkdownEditorHandle | null>
  liveNotePanelPath: string | null
  setLiveNotePanelPath: Dispatch<SetStateAction<string | null>>
  handleDeckSlideChange: (slideNumber: number, slideCount: number) => void
}

export function FilePage({ selectedPath, editor, wikiLinkConfig, markdownEditorRef, liveNotePanelPath, setLiveNotePanelPath, handleDeckSlideChange }: FilePageProps) {
  const {
    viewingHistoricalVersion, versionHistoryPath, setVersionHistoryPath, setViewingHistoricalVersion,
    frontmatterByPathRef, editorContentByPath, editorPathRef, editorContent, editorContentRef, initialContentRef,
    handleEditorChange, untitledRenameReadyPathsRef, handleImageUpload, editorSessionByPath, setInitialContentForPath,
    fileHistoryHandlersRef, googleDocSyncDirection, syncGoogleDocDown, syncGoogleDocUp,
  } = editor
  return (
    <>
    {/* Always-mounted persistent cache for HTML/PDF — hidden when active file is something else, so iframes preserve scroll/page/zoom across switches. */}
    <div
      className="flex-1 min-h-0 overflow-hidden"
      style={{ display: isCacheableViewerPath(selectedPath) ? 'block' : 'none' }}
    >
      <PersistentViewerCache activePath={selectedPath} />
    </div>
    {!isCacheableViewerPath(selectedPath) && (
    selectedPath.endsWith('.md') ? (
      <div className="flex-1 min-h-0 flex flex-row overflow-hidden">
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* The note's frontmatter and which file the editor holds live in the editor's
              refs, read here as they were in App.tsx (the React Compiler lint never
              checked that render; 2026-12-12). */}
          {/* eslint-disable react-hooks/refs */}
          {(() => {
            const notePath = selectedPath
            const isViewingHistory = viewingHistoricalVersion && versionHistoryPath === notePath
            const noteFrontmatter = frontmatterByPathRef.current.get(notePath) ?? null
            const linkedGoogleDoc = parseLinkedGoogleDocFrontmatter(noteFrontmatter)
            const noteContent = isViewingHistory
              ? viewingHistoricalVersion.content
              : editorContentByPath[notePath]
                ?? (editorPathRef.current === notePath ? editorContent : '')
            return (
              <div
                // Keyed by path: switching files remounts the
                // editor with a fresh undo history.
                key={notePath}
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
                data-file-tab-panel={notePath}
              >
                <MarkdownEditor
                  ref={(el) => { markdownEditorRef.current = el }}
                  content={noteContent}
                  notePath={notePath}
                  onChange={(markdown) => { if (!isViewingHistory) handleEditorChange(notePath, markdown) }}
                  onPrimaryHeadingCommit={() => {
                    untitledRenameReadyPathsRef.current.add(notePath)
                  }}
                  preserveUntitledTitleHeading={isUntitledPlaceholderName(getBaseName(notePath))}
                  placeholder="Start writing..."
                  wikiLinks={wikiLinkConfig}
                  onImageUpload={handleImageUpload}
                  editorSessionKey={editorSessionByPath[notePath] ?? 0}
                  frontmatter={noteFrontmatter}
                  onFrontmatterChange={(newRaw) => {
                    frontmatterByPathRef.current.set(notePath, newRaw)
                    // Write updated frontmatter to disk immediately
                    const currentBody = editorContentRef.current
                    const fullContent = joinFrontmatter(newRaw, currentBody)
                    setInitialContentForPath(notePath, splitFrontmatter(fullContent).body)
                    initialContentRef.current = splitFrontmatter(fullContent).body
                    void window.ipc.invoke('workspace:writeFile', {
                      path: notePath,
                      data: fullContent,
                      opts: { encoding: 'utf8' },
                    })
                  }}
                  onHistoryHandlersChange={(handlers) => {
                    fileHistoryHandlersRef.current = handlers ?? null
                  }}
                  editable={!isViewingHistory}
                  googleDoc={linkedGoogleDoc && !isViewingHistory ? {
                    title: linkedGoogleDoc.title,
                    isSyncing: googleDocSyncDirection,
                    lastSyncedAt: linkedGoogleDoc.syncedAt,
                    onOpen: () => {
                      if (linkedGoogleDoc.url) {
                        window.open(linkedGoogleDoc.url, '_blank')
                      }
                    },
                    onSyncDown: () => { void syncGoogleDocDown(notePath) },
                    onSyncUp: () => { void syncGoogleDocUp(notePath) },
                  } : undefined}
                  footer={isIndexedNote(notePath) && !isViewingHistory ? (
                    <NoteReferencesPanel path={notePath} onOpenNote={(p) => wikiLinkConfig.onOpen(stripKnowledgePrefix(p))} />
                  ) : undefined}
                  onExport={async (format) => {
                    const markdown = noteContent
                    const title = getBaseName(notePath)
                    try {
                      await window.ipc.invoke('export:note', { markdown, format, title })
                      analytics.noteExported(format)
                    } catch (err) {
                      console.error('Export failed:', err)
                    }
                  }}
                />
              </div>
            )
          })()}
          {/* eslint-enable react-hooks/refs */}
        </div>
        {isIndexedNote(selectedPath) ? <NoteKeyboard path={selectedPath} /> : null}
        <LiveNoteSidebar
          filePath={liveNotePanelPath}
          onClose={() => setLiveNotePanelPath(null)}
        />
        {versionHistoryPath && (
          <VersionHistoryPanel
            path={versionHistoryPath}
            onClose={() => {
              setVersionHistoryPath(null)
              setViewingHistoricalVersion(null)
            }}
            onSelectVersion={(oid, content) => {
              if (oid === null) {
                setViewingHistoricalVersion(null)
              } else {
                setViewingHistoricalVersion({ oid, content })
              }
            }}
            onRestore={async (oid) => {
              try {
                await window.ipc.invoke('knowledge:restore', {
                  path: versionHistoryPath.startsWith('knowledge/')
                    ? versionHistoryPath.slice('knowledge/'.length)
                    : versionHistoryPath,
                  oid,
                })
                // Reload file content
                const result = await window.ipc.invoke('workspace:readFile', { path: versionHistoryPath })
                handleEditorChange(versionHistoryPath, result.data)
                setViewingHistoricalVersion(null)
                setVersionHistoryPath(null)
              } catch (err) {
                sayFailed('Could not restore that version', err)
              }
            }}
          />
        )}
      </div>
    ) : (
      <div className="flex-1 min-h-0 overflow-hidden">
        <DocumentFileViewer path={selectedPath ?? ''} onSlideChange={handleDeckSlideChange} />
      </div>
    )
    )}
    </>
  )
}
