import { toast as notify } from '@/components/kit/toast'
import { AutoBanner } from '@/components/spaces/auto-banner'
import { AUTO_TOAST } from '@/lib/spaces-auto-route'
import { clearFindSession, findNext, landingOf, searchInstead, useFindSession, type FindLanding, type FindNav } from '@/lib/spaces-find'
import * as analytics from '@/lib/analytics'
import { useI18n } from '@/i18n'

// The /find banner (2026-09-24): 'Match 1 of 4 for "…"' with "Next match",
// "Open search", and a close. Rendered by both panes; it shows only in the
// pane the current pick landed in, and moves with the next pick. Plain words
// on purpose (2026-09-24 review): the first cut read "Found for … 1 of 4 ·
// Not this, next" and was hard to parse at a glance.
export function FindBanner({ orgId, spaceId, pane, nav }: {
    orgId: string
    spaceId: string
    pane: FindLanding
    nav: FindNav
}) {
    const { t } = useI18n()
    const session = useFindSession()
    if (!session || session.orgId !== orgId || session.spaceId !== spaceId) return null
    const current = session.ranked[session.index]
    if (!current) return null
    const landing = landingOf(current)
    const here = pane.pane === 'stream' ? landing.pane === 'stream' : landing.pane === 'thread' && landing.rootMessageId === pane.rootMessageId
    if (!here) return null

    const hasNext = session.index + 1 < session.ranked.length
    const query = session.query
    const next = () => {
        analytics.spacesFind({ outcome: 'next' })
        if (!findNext(nav)) {
            notify.info(t('find.noMoreMatches'), { ...AUTO_TOAST, action: { label: t('find.openSearch'), onClick: () => searchInstead(query) } })
        }
    }
    const search = () => {
        analytics.spacesFind({ outcome: 'search-instead' })
        clearFindSession()
        searchInstead(query)
    }
    return (
        <AutoBanner
            message={t('find.matchOfFor', { current: session.index + 1, total: session.ranked.length, query })}
            actions={[...(hasNext ? [{ label: t('find.nextMatch'), onClick: next }] : []), { label: t('find.openSearch'), onClick: search }]}
            onDismiss={clearFindSession}
            dismissTitle={t('common.close')}
        />
    )
}
