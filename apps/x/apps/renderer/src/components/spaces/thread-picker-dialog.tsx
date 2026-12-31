import { useMemo, useState } from 'react'
import { MessagesSquare } from 'lucide-react'
import type { autoRoute } from '@x/shared'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { threadLabelOf } from '@/lib/spaces-conventions'
import { formatFeedTime } from '@/lib/spaces-presentation'
import { SearchField } from '@/components/kit/search-field'
import { RowButton } from '@/components/kit/button'
import { useI18n } from '@/i18n'

// "Pick a thread" on a held stream verdict (2026-09-23): the same candidates
// Auto sees, newest activity first, for the person to choose from when Jev
// read the message as new and they know better. Picking stages the text in
// that thread; nothing posts here.
export function ThreadPickerDialog({ candidates, onPick, onClose }: {
    candidates: autoRoute.RouteCandidate[]
    onPick: (rootMessageId: string) => void
    onClose: () => void
}) {
    const [query, setQuery] = useState('')
    const rows = useMemo(
        () => candidates.map((c) => ({
            id: c.rootMessageId,
            label: c.title ?? threadLabelOf(c.rootText),
            sub: [
                c.rootAuthor,
                c.replyCount === 0 ? 'no replies yet' : `${c.replyCount} ${c.replyCount === 1 ? 'reply' : 'replies'}`,
                formatFeedTime(c.lastActivityAt),
            ].filter(Boolean).join(' · '),
            haystack: `${c.title ?? ''} ${c.rootText} ${c.rootAuthor ?? ''}`.toLowerCase(),
        })),
        [candidates],
    )
    const q = query.trim().toLowerCase()
    const { t } = useI18n()
    const shown = q ? rows.filter((r) => r.haystack.includes(q)) : rows

    return (
        <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
            <DialogContent>
                <DialogTitle className="flex items-center gap-2">
                    <MessagesSquare className="size-4" />
                    {t('threadPicker.title')}
                </DialogTitle>
                <SearchField value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} placeholder={t('threadPicker.placeholder')} autoFocus />
                <div className="-mx-2 max-h-80 overflow-y-auto">
                    {shown.length === 0 && <div className="px-3 py-6 text-center text-base text-muted-foreground">{t('threadPicker.noMatch')}</div>}
                    {shown.map((r) => (
                        <RowButton
                            key={r.id}
                            type="button"
                            onClick={() => onPick(r.id)}
                            className="flex flex-col items-start gap-0.5 px-3 py-2"
                        >
                            <span className="w-full truncate text-base">{r.label}</span>
                            <span className="text-sm text-muted-foreground">{r.sub}</span>
                        </RowButton>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    )
}
