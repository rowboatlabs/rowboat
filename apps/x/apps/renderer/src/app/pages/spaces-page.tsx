import type { Dispatch, SetStateAction } from 'react'
import type { ConfigTab } from '@/components/settings-dialog'
import { SpacesAccount } from '@/components/spaces-account'
import { SpacesView } from '@/components/spaces-view'
import type { useNavigation } from '@/app/use-navigation'
import type { useViewState } from '@/app/use-view-state'

// Spaces (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 7): the
// open space or org view, with its own sidebar.

type SpacesPageProps = {
  active: boolean
  setMenuSettings: Dispatch<SetStateAction<{ open: boolean; tab: ConfigTab }>>
  spaceSelection: ReturnType<typeof useViewState>['spaceSelection']
  selectSpace: ReturnType<typeof useViewState>['selectSpace']
  railSelection: ReturnType<typeof useViewState>['railSelection']
  setRailSelection: ReturnType<typeof useViewState>['setRailSelection']
  navigateToView: ReturnType<typeof useNavigation>['navigateToView']
  openSpace: ReturnType<typeof useNavigation>['openSpace']
  openBrowse: ReturnType<typeof useNavigation>['openBrowse']
  openAgents: ReturnType<typeof useNavigation>['openAgents']
  openChart: ReturnType<typeof useNavigation>['openChart']
  openOrgSettings: ReturnType<typeof useNavigation>['openOrgSettings']
  openActivity: ReturnType<typeof useNavigation>['openActivity']
  openAssistantRun: ReturnType<typeof useNavigation>['openAssistantRun']
}

export function SpacesPage({ active, setMenuSettings, spaceSelection, selectSpace, railSelection, setRailSelection, navigateToView, openSpace, openBrowse, openAgents, openChart, openOrgSettings, openActivity, openAssistantRun }: SpacesPageProps) {
  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <SpacesView
        active={active}
        accountMenu={<SpacesAccount onOpenSettings={() => setMenuSettings({ open: true, tab: 'account' })} />}
        selection={spaceSelection}
        onSelect={selectSpace}
        onSwitchSpace={openSpace}
        railSelection={railSelection}
        onRailSelect={(rail) => {
          // In-space navigation is real navigation: each selection is a history entry,
          // so the top ‹ › retrace general → topic → file.
          if (spaceSelection && spaceSelection.spaceId) void navigateToView({ type: 'spaces', orgId: spaceSelection.orgId, spaceId: spaceSelection.spaceId, rail })
          else setRailSelection(rail)
        }}
        // Activity → a message: one navigation entry that opens the
        // space (or thread) and lands on the row.
        onOpenMessage={(target) => void navigateToView({ type: 'spaces', ...target })}
        onOpenBrowse={openBrowse}
        onOpenAgents={openAgents}
        onOpenChart={openChart}
        onOpenOrgSettings={openOrgSettings}
        onOpenActivity={openActivity}
        onOpenSession={openAssistantRun}
      />
    </div>
  )
}
