import type { Dispatch, SetStateAction } from 'react'
import { BasesView, DEFAULT_BASE_CONFIG } from '@/components/bases-view'
import { BASES_DEFAULT_TAB_PATH } from '@/app/files'
import type { useFileEditor } from '@/app/use-file-editor'
import type { useKnowledgeActions } from '@/app/use-knowledge-actions'
import type { TreeNode } from '@/app/use-knowledge-tree'
import type { useNavigation } from '@/app/use-navigation'

// A base (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 7): a saved
// table over the Brain's notes, or the default one a top-level folder opens.

type BasesPageProps = {
  selectedPath: string
  tree: TreeNode[]
  knowledgeActions: ReturnType<typeof useKnowledgeActions>['knowledgeActions']
  navigateToFile: ReturnType<typeof useNavigation>['navigateToFile']
  baseConfigByPath: ReturnType<typeof useFileEditor>['baseConfigByPath']
  handleBaseConfigChange: ReturnType<typeof useFileEditor>['handleBaseConfigChange']
  handleBaseSave: (path: string, name: string | null) => Promise<void>
  externalBaseSearch: string | undefined
  setExternalBaseSearch: Dispatch<SetStateAction<string | undefined>>
}

export function BasesPage({ selectedPath, tree, knowledgeActions, navigateToFile, baseConfigByPath, handleBaseConfigChange, handleBaseSave, externalBaseSearch, setExternalBaseSearch }: BasesPageProps) {
  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <BasesView
        tree={tree}
        onSelectNote={(path) => navigateToFile(path)}
        config={baseConfigByPath[selectedPath] ?? DEFAULT_BASE_CONFIG}
        onConfigChange={(cfg) => handleBaseConfigChange(selectedPath, cfg)}
        isDefaultBase={selectedPath === BASES_DEFAULT_TAB_PATH}
        onSave={(name) => void handleBaseSave(selectedPath, name)}
        externalSearch={externalBaseSearch}
        onExternalSearchConsumed={() => setExternalBaseSearch(undefined)}
        actions={{
          rename: knowledgeActions.rename,
          remove: knowledgeActions.remove,
          copyPath: knowledgeActions.copyPath,
          revealInFileManager: knowledgeActions.revealInFileManager,
        }}
      />
    </div>
  )
}
