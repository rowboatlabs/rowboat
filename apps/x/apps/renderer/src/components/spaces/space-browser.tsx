import { useState } from 'react'
import { Hash } from 'lucide-react'
import { useSpaceDirectory, loadSpaceDirectory } from '@/hooks/use-space-directory'
import { Badge } from '@/components/kit/badge'
import { List, ListRow, ListRowTarget } from '@/components/kit/list'
import { SearchField } from '@/components/kit/search-field'
import { EmptyState, ErrorState, LoadingState, Page } from '@/components/kit/page'
import { useI18n } from '@/i18n'


export function SpaceBrowser({ orgId, onOpenSpace, active }: { orgId: string; memberId?: string; onOpenSpace: (orgId: string, spaceId: string) => void; active: boolean }) {
    const { t } = useI18n()
    const directory = useSpaceDirectory(orgId, active)
    const [query, setQuery] = useState('')
    const rows = directory.entries.filter(e => e.space.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
        .sort((a, b) => a.space.name.localeCompare(b.space.name) || a.space.id.localeCompare(b.space.id))
    return <Page label={t('sidebar.browseSpaces')} title={t('sidebar.browseSpaces')} description={t('browse.desc')}
        toolbar={<SearchField placeholder={t('browse.searchPlaceholder')} value={query} onChange={e => setQuery(e.target.value)} onClear={() => setQuery('')} />}>
        {directory.error ? <ErrorState title={t('browse.loadFailed')} onRetry={() => void loadSpaceDirectory(orgId)}>{directory.error}</ErrorState>
        : !directory.supported ? <EmptyState title={t('browse.needNewerServerTitle')}>{t('browse.needNewerServerBody')}</EmptyState>
        : !directory.loaded ? <LoadingState label={t('browse.loadingSpaces')} />
        : rows.length === 0 ? <EmptyState title={query ? t('browse.noSearchMatches') : t('browse.noOpenSpaces')} />
        // The kit's list (2026-12-10, "pages look the same"): a card of rows, where the
        // rows had rounded hovers between full-width rules.
        : <List aria-label={t('browse.openSpacesAria')}>{rows.map(({ space, joined }) => <ListRow key={space.id}>
            <Hash className="size-4 shrink-0 text-muted-foreground" />
            <ListRowTarget aria-label={`${space.name} ${joined ? t('browse.joined') : t('browse.preview')}`} className="min-w-0 flex-1 truncate" onClick={() => onOpenSpace(orgId, space.id)}>{space.name}</ListRowTarget>
            {space.isDefault && <Badge variant="outline" size="md" title={t('browse.defaultTooltip')}>{t('browse.defaultBadge')}</Badge>}
            <span className="text-sm text-muted-foreground">{joined ? t('browse.joined') : t('browse.preview')}</span>
        </ListRow>)}</List>}
    </Page>
}
