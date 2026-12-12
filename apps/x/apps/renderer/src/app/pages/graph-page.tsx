import { GraphView } from '@/components/graph-view'
import type { useGraphData } from '@/app/use-graph-data'
import type { useNavigation } from '@/app/use-navigation'

// The knowledge graph on its own page (moved out of App.tsx, 2026-12-12,
// "splitting App.tsx" step 7).

type GraphPageProps = {
  graphData: ReturnType<typeof useGraphData>['graphData']
  graphStatus: ReturnType<typeof useGraphData>['graphStatus']
  graphError: ReturnType<typeof useGraphData>['graphError']
  navigateToFile: ReturnType<typeof useNavigation>['navigateToFile']
}

export function GraphPage({ graphData, graphStatus, graphError, navigateToFile }: GraphPageProps) {
  return (
    <div className="flex-1 min-h-0">
      <GraphView
        nodes={graphData.nodes}
        edges={graphData.edges}
        isLoading={false}
        error={graphStatus === 'error' ? (graphError ?? 'Failed to build graph') : null}
        onSelectNode={(path) => {
          navigateToFile(path)
        }}
      />
    </div>
  )
}
