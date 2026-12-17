import { useState } from 'react'
import { Hash } from 'lucide-react'
import { useSpaceDirectory, loadSpaceDirectory } from '@/hooks/use-space-directory'
import { Badge } from '@/components/kit/badge'
import { List, ListRow, ListRowTarget } from '@/components/kit/list'
import { SearchField } from '@/components/kit/search-field'
import { EmptyState, ErrorState, LoadingState, Page } from '@/components/kit/page'


export function SpaceBrowser({ orgId, onOpenSpace, active }: { orgId: string; memberId?: string; onOpenSpace: (orgId: string, spaceId: string) => void; active: boolean }) {
    const directory = useSpaceDirectory(orgId, active)
    const [query, setQuery] = useState('')
    const rows = directory.entries.filter(e => e.space.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
        .sort((a, b) => a.space.name.localeCompare(b.space.name) || a.space.id.localeCompare(b.space.id))
    return <Page label="Browse spaces" title="Browse spaces" description="Explore open spaces in your team. Join when you’re ready to participate."
        toolbar={<SearchField placeholder="Search spaces" value={query} onChange={e => setQuery(e.target.value)} onClear={() => setQuery('')} />}>
        {directory.error ? <ErrorState title="Could not load the open spaces" onRetry={() => void loadSpaceDirectory(orgId)}>{directory.error}</ErrorState>
        : !directory.supported ? <EmptyState title="Open spaces need a newer server">This server needs an update to support open spaces.</EmptyState>
        : !directory.loaded ? <LoadingState label="Loading spaces…" />
        : rows.length === 0 ? <EmptyState title={query ? 'No spaces match your search' : 'No open spaces yet'} />
        // The kit's list (2026-12-10, "pages look the same"): a card of rows, where the
        // rows had rounded hovers between full-width rules.
        : <List aria-label="Open spaces">{rows.map(({ space, joined }) => <ListRow key={space.id}>
            <Hash className="size-4 shrink-0 text-muted-foreground" />
            <ListRowTarget aria-label={`${space.name} ${joined ? 'Joined' : 'Preview'}`} className="min-w-0 flex-1 truncate" onClick={() => onOpenSpace(orgId, space.id)}>{space.name}</ListRowTarget>
            {space.isDefault && <Badge variant="outline" size="md" title="Everyone who joins the server joins this space">Default</Badge>}
            <span className="text-sm text-muted-foreground">{joined ? 'Joined' : 'Preview'}</span>
        </ListRow>)}</List>}
    </Page>
}
