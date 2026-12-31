import type { spaces } from '@x/shared'
import { MemberAvatar } from '@/components/spaces/atoms'
import { actorLabel, reasonLabel, excerptOf } from '@/lib/spaces-activity'
import { formatFeedTime } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'
import { RowButton } from '@/components/kit/button'
import { getIntlLocale, useI18n } from '@/i18n'

type Item = spaces.SpacesActivityItem

// The rail's row (components/spaces/recent-activity.tsx): one event, compact.
// The Activity page drew a larger row from here too until 2026-12-17, when it
// became a row per conversation (activity-conversation-row.tsx).
export function ActivityRow({ item, names, spaceNames, onOpen }: { item: Item; names: ReadonlyMap<string, string>; spaceNames: ReadonlyMap<string, string>; onOpen: () => void }) {
    const { t } = useI18n()
    const lead = item.actors[0]
    const who = actorLabel(item.actors, names)
    // A long message's summary is its point (2026-10-25); Activity shows that.
    const excerpt = excerptOf(item.message.summary ?? item.message.body, names, spaceNames)
    return (
        <RowButton onClick={onOpen}
            className="group flex items-start gap-1.5 px-1.5 py-1.5"
            title={`${who} ${reasonLabel(item)}\n${excerpt}\n${new Date(item.at).toLocaleString(getIntlLocale())}`}>
            <span className="mt-[9px] flex w-1.5 shrink-0 justify-center">
                {item.unread && <span className="size-1.5 rounded-full bg-destructive" aria-label={t('activityRow.unread')} />}
            </span>
            <MemberAvatar id={lead?.memberId ?? ''} name={names.get(lead?.memberId ?? '') ?? who} size="sm" className="mt-0.5 size-5 rounded-sm text-2xs" />
            <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-sm"><span className={cn('font-semibold', !item.unread && 'font-medium')}>{who}</span></span>
                    <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{formatFeedTime(item.at)}</span>
                </span>
                <span className="block truncate text-xs text-muted-foreground">{reasonLabel(item)}</span>
                <span className={cn('mt-0.5 block truncate text-sm', item.unread ? 'text-foreground' : 'text-muted-foreground')}>
                    {item.kind === 'reaction' && <span className="text-muted-foreground">{t('activityRow.youPrefix')}</span>}
                    {excerpt || <span className="italic text-muted-foreground">{t('activityRow.noText')}</span>}
                </span>
            </span>
        </RowButton>
    )
}
