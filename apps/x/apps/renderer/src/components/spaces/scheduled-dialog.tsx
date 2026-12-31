import { useEffect, useState } from 'react'
import { Bell, Clock, X as XIcon } from 'lucide-react'
import type { ipc } from '@x/shared'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { IconButton } from '@/components/kit/button'
import { useMemberNames } from '@/components/spaces/member-text'
import { messageExcerpt } from '@/components/spaces/bookmarks'
import { useSpaceNames } from '@/hooks/use-spaces'
import { formatScheduleTime } from '@/lib/spaces-schedule'
import { toast } from '@/components/kit/toast'
import { LoadingState } from '@/components/kit/page'
import { List, ListRow, ListRowActions } from '@/components/kit/list'
import { useI18n } from '@/i18n'

// Pending scheduled sends and reminders for this space — main's queue,
// listed and cancellable. Opened from the space header's ⋯ menu.

type ScheduledRow = ipc.IPCChannels['spaces:listScheduled']['res']['items'][number]

export function ScheduledDialog({ orgId, spaceId, onClose }: {
    orgId: string
    spaceId: string
    onClose: () => void
}) {
    const memberNames = useMemberNames()
    const spaceNames = useSpaceNames(orgId)
    const { t } = useI18n()
    const [items, setItems] = useState<ScheduledRow[] | null>(null)

    useEffect(() => {
        let cancelled = false
        void window.ipc
            .invoke('spaces:listScheduled', { orgId, spaceId })
            .then((res) => {
                if (!cancelled) setItems(res.items)
            })
            .catch(() => {
                if (!cancelled) setItems([])
            })
        return () => {
            cancelled = true
        }
    }, [orgId, spaceId])

    const cancel = async (id: string) => {
        try {
            await window.ipc.invoke('spaces:cancelScheduled', { id })
            setItems((prev) => prev?.filter((i) => i.id !== id) ?? prev)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('scheduled.cancelFailed'))
        }
    }

    return (
        <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
            <DialogContent>
                <DialogTitle className="flex items-center gap-2">
                    <Clock className="size-4" /> {t('scheduled.title')}
                </DialogTitle>
                <div className="max-h-72 overflow-y-auto">
                    {items === null && (
                        <LoadingState size="sm" />
                    )}
                    {/* A kit list (2026-12-10, "pages look the same"): the rows open nothing, so
                        they draw no hover; Cancel shows on hover and on focus, where the
                        keyboard could not reach it. */}
                    {items && items.length > 0 && <List variant="plain" aria-label={t('scheduled.title')}>{items.map((item) => (
                        <ListRow key={item.id} size="sm" className="items-start gap-2">
                            {item.kind === 'reminder' ? (
                                <Bell className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                                <Clock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <div className="min-w-0 flex-1">
                                <div className="text-xs text-muted-foreground">
                                    {item.kind === 'reminder' ? t('scheduled.reminder') : t('scheduled.sends')} · {formatScheduleTime(new Date(item.at))}
                                </div>
                                <div className="truncate text-base">{messageExcerpt(item.body, memberNames, spaceNames)}</div>
                            </div>
                            <ListRowActions reveal className="mt-0.5">
                                <IconButton
                                    label={t('common.cancel')}
                                    tooltip={t('common.cancel')}
                                    variant="destructive-ghost"
                                    size="xs"
                                    onClick={() => void cancel(item.id)}
                                >
                                    <XIcon className="size-3.5" />
                                </IconButton>
                            </ListRowActions>
                        </ListRow>
                    ))}</List>}
                    {items?.length === 0 && (
                        <div className="px-1 py-3 text-base text-muted-foreground">
                            {t('scheduled.empty')}
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
