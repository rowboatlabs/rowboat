import type { Dispatch, SetStateAction } from 'react'
import type { SpaceThreadOrigin } from '@x/shared/src/origins.js'
import { ChatHistoryView } from '@/components/chat-history-view'
import type { PaletteScope } from '@/lib/command-palette/destinations'
import { failed, sayFailed } from '@/lib/say-failed'
import type { useChatTabs } from '@/app/use-chat-tabs'
import type { useNavigation } from '@/app/use-navigation'

// Chat history (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 7):
// the person's chats and the space threads their agent answered in, with rename
// and delete.

type ChatHistoryPageProps = {
  runs: ReturnType<typeof useChatTabs>['runs']
  setRuns: ReturnType<typeof useChatTabs>['setRuns']
  loadRuns: ReturnType<typeof useChatTabs>['loadRuns']
  runId: string | null
  processingRunIds: Set<string>
  openAssistantRun: ReturnType<typeof useNavigation>['openAssistantRun']
  navigateToView: ReturnType<typeof useNavigation>['navigateToView']
  handleRunDeleted: (rid: string) => void
  handleNewChatTab: () => void
  setSearchDefaultScope: Dispatch<SetStateAction<PaletteScope | undefined>>
  setIsSearchOpen: Dispatch<SetStateAction<boolean>>
}

export function ChatHistoryPage({ runs, setRuns, loadRuns, runId, processingRunIds, openAssistantRun, navigateToView, handleRunDeleted, handleNewChatTab, setSearchDefaultScope, setIsSearchOpen }: ChatHistoryPageProps) {
  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <ChatHistoryView
        runs={runs}
        currentRunId={runId}
        processingRunIds={processingRunIds}
        onSelectRun={openAssistantRun}
        onOpenSpaceThread={(origin: SpaceThreadOrigin) => {
          void navigateToView({ type: 'spaces', orgId: origin.orgId, spaceId: origin.spaceId, rail: { kind: 'thread', rootMessageId: origin.threadRootId } })
        }}
        onRenameRun={(rid, title) => {
          void window.ipc.invoke('sessions:setTitle', { sessionId: rid, title })
            .then(() => setRuns((prev) => prev.map((r) => (r.id === rid ? { ...r, title } : r))))
            .catch(failed('Could not rename the chat'))
        }}
        onDeleteRun={async (rid) => {
          try {
            await window.ipc.invoke('sessions:delete', { sessionId: rid })
            handleRunDeleted(rid)
            await loadRuns()
          } catch (err) {
            sayFailed('Could not delete the chat', err)
          }
        }}
        onNewChat={handleNewChatTab}
        onOpenSearch={() => { setSearchDefaultScope('chats'); setIsSearchOpen(true) }}
      />
    </div>
  )
}
