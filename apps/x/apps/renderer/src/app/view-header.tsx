import { useRef } from 'react'
import type { Dispatch, ReactNode, SetStateAction } from 'react'
import { CheckIcon, HistoryIcon, MessageSquare, Plus } from 'lucide-react'
import { IconButton } from '@/components/kit/button'
import { Spinner } from '@/components/kit/page'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { TabBar } from '@/components/tab-bar'
import { useTitlebarTabsClearance } from '@/hooks/use-titlebar-tabs-clearance'
import type { useChatTabs } from '@/app/use-chat-tabs'
import type { useFileEditor } from '@/app/use-file-editor'
import type { useNavigation } from '@/app/use-navigation'
import type { Section } from '@/app/view-state'

// What the title bar shows for the current view (moved out of App.tsx,
// 2026-12-12, "splitting App.tsx" step 7): the chat's own header, the file tabs,
// or the view's title; whether the note is saved; version history; and the
// buttons for a new chat and the chat sidebar.

/** A header title that stops short of the centred Spaces | Local tabs. */
function ClearedTitle({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  useTitlebarTabsClearance(ref)
  return <span ref={ref} className="truncate text-base font-medium text-ink-secondary">{children}</span>
}

type ViewHeaderProps = {
  isFullScreenChat: boolean
  setAssistantHeaderHost: Dispatch<SetStateAction<HTMLDivElement | null>>
  currentViewState: ReturnType<typeof useNavigation>['currentViewState']
  currentViewTitle: ReturnType<typeof useNavigation>['currentViewTitle']
  selectedPath: string | null
  openFilePaths: string[]
  switchFileTab: ReturnType<typeof useNavigation>['switchFileTab']
  closeFileTabs: ReturnType<typeof useNavigation>['closeFileTabs']
  isSaving: boolean
  lastSaved: Date | null
  versionHistoryPath: ReturnType<typeof useFileEditor>['versionHistoryPath']
  setVersionHistoryPath: ReturnType<typeof useFileEditor>['setVersionHistoryPath']
  setViewingHistoricalVersion: ReturnType<typeof useFileEditor>['setViewingHistoricalVersion']
  section: Section | null
  isBrowserOpen: boolean
  handleNewChatTab: () => void
  assistantLayout: Pick<ReturnType<typeof useChatTabs>['assistantLayout'], 'sidebarVisible'>
  toggleChatSidebar: () => void
}

export function ViewHeader({ isFullScreenChat, setAssistantHeaderHost, currentViewState, currentViewTitle, selectedPath, openFilePaths, switchFileTab, closeFileTabs, isSaving, lastSaved, versionHistoryPath, setVersionHistoryPath, setViewingHistoricalVersion, section, isBrowserOpen, handleNewChatTab, assistantLayout, toggleChatSidebar }: ViewHeaderProps) {
  return (
    <>
      {isFullScreenChat ? (
        // The chat's own title, ▾ history and actions land here
        // (assistant/chat.tsx), one bar instead of two (2026-10-22).
        <div ref={setAssistantHeaderHost} className="flex min-w-0 flex-1 items-stretch" />
      ) : currentViewState.type === 'file' && selectedPath ? (
        <TabBar
          tabs={openFilePaths.includes(selectedPath) ? openFilePaths : [...openFilePaths, selectedPath]}
          activeTabId={selectedPath}
          getTabId={(path) => path}
          getTabTitle={(path) => path.split('/').pop() ?? path}
          onSwitchTab={switchFileTab}
          onCloseTab={(path) => closeFileTabs([path])}
          onCloseTabs={closeFileTabs}
          layout="scroll"
          allowSingleTabClose
        />
      ) : (
        <div className="flex min-w-0 flex-1 items-center self-center">
          <ClearedTitle>{currentViewTitle}</ClearedTitle>
        </div>
      )}
      {selectedPath && selectedPath.endsWith('.md') && (
        <div className="flex items-center gap-1 text-sm text-muted-foreground self-center shrink-0 pl-2">
          {isSaving ? (
            <>
              <Spinner size="xs" />
              <span>Saving...</span>
            </>
          ) : lastSaved ? (
            <>
              <CheckIcon className="size-3 text-success" />
              <span>Saved</span>
            </>
          ) : null}
        </div>
      )}
      {selectedPath && selectedPath.startsWith('knowledge/') && selectedPath.endsWith('.md') && (
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              type="button"
              size="lg"
              onClick={() => {
                if (versionHistoryPath) {
                  setVersionHistoryPath(null)
                  setViewingHistoricalVersion(null)
                } else {
                  setVersionHistoryPath(selectedPath)
                }
              }}
              aria-pressed={!!versionHistoryPath}
              className="titlebar-no-drag self-center"
              label="Version history"
            >
              <HistoryIcon />
            </IconButton>
          </TooltipTrigger>
          <TooltipContent side="bottom">Version history</TooltipContent>
        </Tooltip>
      )}
      {section === 'home' && !isBrowserOpen && (
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              type="button"
              size="lg"
              onClick={handleNewChatTab}
              className="titlebar-no-drag self-center"
              label="New chat"
            >
              <Plus className="size-5" />
            </IconButton>
          </TooltipTrigger>
          <TooltipContent side="bottom">New chat</TooltipContent>
        </Tooltip>
      )}
      {!assistantLayout.sidebarVisible && (
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              type="button"
              size="lg"
              onClick={toggleChatSidebar}
              className="titlebar-no-drag ml-auto self-center"
              label="Open chat sidebar"
            >
              <MessageSquare />
            </IconButton>
          </TooltipTrigger>
          <TooltipContent side="bottom">Open chat sidebar</TooltipContent>
        </Tooltip>
      )}
    </>
  )
}
