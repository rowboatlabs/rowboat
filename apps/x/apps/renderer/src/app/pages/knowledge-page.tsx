import type { Dispatch, SetStateAction } from 'react'
import { BasesView, DEFAULT_BASE_CONFIG } from '@/components/bases-view'
import { GraphView } from '@/components/graph-view'
import { KnowledgeView, type KnowledgeViewMode } from '@/components/knowledge-view'
import type { PaletteScope } from '@/lib/command-palette/destinations'
import { BASES_DEFAULT_TAB_PATH } from '@/app/files'
import type { useFileEditor } from '@/app/use-file-editor'
import type { useGraphData } from '@/app/use-graph-data'
import type { useKnowledgeActions } from '@/app/use-knowledge-actions'
import type { TreeNode } from '@/app/use-knowledge-tree'
import type { useNavigation } from '@/app/use-navigation'

// The Brain (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 7): its
// graph, its base and its files, one at a time.

type KnowledgePageProps = {
  tree: TreeNode[]
  knowledgeActions: ReturnType<typeof useKnowledgeActions>['knowledgeActions']
  knowledgeViewMode: KnowledgeViewMode
  setKnowledgeViewMode: Dispatch<SetStateAction<KnowledgeViewMode>>
  knowledgeViewFolderPath: string | null
  graphData: ReturnType<typeof useGraphData>['graphData']
  graphStatus: ReturnType<typeof useGraphData>['graphStatus']
  graphError: ReturnType<typeof useGraphData>['graphError']
  navigateToFile: ReturnType<typeof useNavigation>['navigateToFile']
  navigateToView: ReturnType<typeof useNavigation>['navigateToView']
  baseConfigByPath: ReturnType<typeof useFileEditor>['baseConfigByPath']
  handleBaseConfigChange: ReturnType<typeof useFileEditor>['handleBaseConfigChange']
  handleBaseSave: (path: string, name: string | null) => Promise<void>
  externalBaseSearch: string | undefined
  setExternalBaseSearch: Dispatch<SetStateAction<string | undefined>>
  setSearchDefaultScope: Dispatch<SetStateAction<PaletteScope | undefined>>
  setIsSearchOpen: Dispatch<SetStateAction<boolean>>
  handleVoiceNoteCreated: (notePath: string) => Promise<void>
}

export function KnowledgePage({ tree, knowledgeActions, knowledgeViewMode, setKnowledgeViewMode, knowledgeViewFolderPath, graphData, graphStatus, graphError, navigateToFile, navigateToView, baseConfigByPath, handleBaseConfigChange, handleBaseSave, externalBaseSearch, setExternalBaseSearch, setSearchDefaultScope, setIsSearchOpen, handleVoiceNoteCreated }: KnowledgePageProps) {
  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <KnowledgeView
        tree={tree}
        actions={{
          createNote: knowledgeActions.createNote,
          addGoogleDoc: knowledgeActions.addGoogleDoc,
          createFolder: knowledgeActions.createFolder,
          rename: knowledgeActions.rename,
          remove: knowledgeActions.remove,
          copyPath: knowledgeActions.copyPath,
          revealInFileManager: knowledgeActions.revealInFileManager,
        }}
        mode={knowledgeViewMode}
        onModeChange={setKnowledgeViewMode}
        graphContent={(
          <GraphView
            nodes={graphData.nodes}
            edges={graphData.edges}
            isLoading={false}
            error={graphStatus === 'error' ? (graphError ?? 'Failed to build graph') : null}
            onSelectNode={(path) => {
              navigateToFile(path)
            }}
          />
        )}
        basisContent={(
          <BasesView
            tree={tree}
            onSelectNote={(path) => navigateToFile(path)}
            config={baseConfigByPath[BASES_DEFAULT_TAB_PATH] ?? DEFAULT_BASE_CONFIG}
            onConfigChange={(cfg) => handleBaseConfigChange(BASES_DEFAULT_TAB_PATH, cfg)}
            isDefaultBase
            onSave={(name) => void handleBaseSave(BASES_DEFAULT_TAB_PATH, name)}
            externalSearch={externalBaseSearch}
            onExternalSearchConsumed={() => setExternalBaseSearch(undefined)}
            actions={{
              rename: knowledgeActions.rename,
              remove: knowledgeActions.remove,
              copyPath: knowledgeActions.copyPath,
              revealInFileManager: knowledgeActions.revealInFileManager,
            }}
          />
        )}
        folderPath={knowledgeViewFolderPath}
        onNavigateFolder={(path) => {
          setKnowledgeViewMode('files')
          void navigateToView({ type: 'knowledge-view', folderPath: path ?? undefined, mode: 'files' })
        }}
        onOpenNote={(path) => navigateToFile(path)}
        onOpenSearch={() => { setSearchDefaultScope('brain'); setIsSearchOpen(true) }}
        onVoiceNoteCreated={handleVoiceNoteCreated}
      />
    </div>
  )
}
