import { useMemo, useState } from 'react'
import { FileText, PenTool } from 'lucide-react'
import type { spaces } from '@x/shared'
import { spaces as spacesLib } from '@x/shared'
import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { filterAttachable } from '@/lib/spaces-documents'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/kit/search-field'
import { useI18n } from '@/i18n'

// The one-file link on a discussion (2026-09-11): pick a live space file and
// the org points the topic row at it (manageTopic attach_document). The list
// is the space's live entries (lib/spaces-documents), the currently linked
// file floating to the top.

export function AttachDocumentDialog({ entries, current, onPick, onClose }: {
    entries: spaces.SpacesAssetEntry[]
    /** The asset id linked today, if any — shown first and marked. */
    current?: string
    /** Picked by asset id. */
    onPick: (assetId: string) => void
    onClose: () => void
}) {
    const [query, setQuery] = useState('')
    const { t } = useI18n()
    const shown = useMemo(() => filterAttachable(entries, query, current), [entries, query, current])

    return (
        <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
            <DialogContent>
                <DialogTitle className="flex items-center gap-2">
                    <FileText className="size-4" /> {current ? t('attachDoc.changeTitle') : t('attachDoc.linkTitle')}
                </DialogTitle>
                <p className="text-sm text-muted-foreground">
                    {t('attachDoc.desc')}
                </p>
                <SearchField autoFocus value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} placeholder={t('attachDoc.searchPlaceholder')} />
                <Card size="none" className="max-h-64 overflow-y-auto p-1">
                    {shown.map((e) => {
                        const linked = e.id === current
                        return (
                            <RowButton
                                key={e.id}
                                selected={linked}
                                onClick={() => onPick(e.id)}
                                className={cn('flex items-center gap-2 px-2 py-1.5 text-sm', linked && 'text-foreground')}
                            >
                                {spacesLib.isWhiteboardPath(e.path) ? (
                                    <PenTool className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : (
                                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <span className="min-w-0 flex-1 truncate font-mono text-sm">{e.path}</span>
                                {linked && <span className="shrink-0 text-xs text-muted-foreground">{t('attachDoc.linked')}</span>}
                            </RowButton>
                        )
                    })}
                    {shown.length === 0 && (
                        <div className="px-2 py-3 text-sm text-muted-foreground">
                            {entries.some((e) => e.state !== 'deleted') ? t('attachDoc.noMatch') : t('attachDoc.noFiles')}
                        </div>
                    )}
                </Card>
                <div className="flex justify-end">
                    <Button variant="outline" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
