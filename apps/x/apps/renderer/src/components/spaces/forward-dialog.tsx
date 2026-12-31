import { invokeSpace } from '@/lib/spaces-invoke'
import { useMemo, useState } from 'react'
import { Forward, Hash, MessagesSquare } from 'lucide-react'
import type { spaces } from '@x/shared'
import { cn } from '@/lib/utils'
import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Textarea } from '@/components/kit/textarea'
import { getSpaceFeed, getSpacesOrgs, useSpaceNames } from '@/hooks/use-spaces'
import { resolveMentions } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { SearchField } from '@/components/kit/search-field'
import { Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// Forward (Discord) / share a message: pick a destination — a topic
// in this space, or another space's stream — add an optional note, send. The
// forwarded copy is a quoted block with attribution, plain markdown on the
// wire. Blob attachments are space-scoped, so cross-space forwards strip
// them and say so; same-space forwards keep images inline.

interface Destination {
    orgId: string
    spaceId: string
    /** The thread to land in; absent = the space's stream. */
    threadRootId?: string
    label: string
    sub: string
    kind: 'general' | 'topic' | 'space'
}

export function ForwardDialog({ org, space, message, memberNames, onClose }: {
    org: { id: string; name: string }
    space: spaces.Space
    message: spaces.Message
    memberNames: Map<string, string>
    onClose: () => void
}) {
    const [query, setQuery] = useState('')
    const [comment, setComment] = useState('')
    const { t } = useI18n()
    const [picked, setPicked] = useState<Destination | null>(null)
    const [sending, setSending] = useState(false)
    const spaceNames = useSpaceNames(org.id)

    const destinations = useMemo<Destination[]>(() => {
        // Straight off the feed store — every known space's topics are kept
        // loaded there, and a dialog's lifetime doesn't need live updates.
        const topics = getSpaceFeed(org.id, space.id).topics
        const out: Destination[] = [
            { orgId: org.id, spaceId: space.id, label: t('tabs.messages'), sub: space.name, kind: 'general' },
        ]
        for (const t of topics) {
            if (t.archived) continue
            out.push({
                orgId: org.id,
                spaceId: space.id,
                threadRootId: t.rootMessageId,
                label: resolveMentions(t.title, memberNames, spaceNames),
                sub: space.name,
                kind: 'topic',
            })
        }
        for (const o of getSpacesOrgs()) {
            for (const s of o.spaces) {
                if (o.id === org.id && s.id === space.id) continue
                out.push({ orgId: o.id, spaceId: s.id, label: s.name, sub: o.name, kind: 'space' })
            }
        }
        return out
    }, [org.id, org.name, space.id, space.name, memberNames, spaceNames])

    const q = query.trim().toLowerCase()
    const shown = q ? destinations.filter((d) => `${d.label} ${d.sub}`.toLowerCase().includes(q)) : destinations

    const send = async () => {
        if (!picked || sending) return
        setSending(true)
        try {
            const cross = picked.orgId !== org.id || picked.spaceId !== space.id
            const authorName = message.author.slack?.name ?? memberNames.get(message.author.memberId) ?? message.author.memberId
            let text = resolveMentions(message.body, memberNames, spaceNames).trim()
            let stripped = false
            if (cross) {
                // Blob links only resolve inside their own space — a forward
                // across the boundary carries the words, not the bytes.
                const next = text
                    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
                    .replace(/\[[^\]]*\]\([^)]*\/b\/[^)]*\)/g, '')
                    .trim()
                stripped = next !== text
                text = next
            }
            const quote = (text || t('bookmarks.attachment')).split('\n').map((l) => `> ${l}`).join('\n')
            const attribution = `> — ${authorName}${cross ? t('forward.inSpace', { space: space.name }) : ''}${stripped ? t('forward.attachmentsNotForwarded') : ''}`
            const body = [comment.trim(), `${quote}\n${attribution}`].filter(Boolean).join('\n\n')
            await invokeSpace('spaces:postMessage', {
                orgId: picked.orgId,
                spaceId: picked.spaceId,
                ...(picked.threadRootId ? { threadRoot: picked.threadRootId } : {}),
                body,
            })
            toast.success(t('forward.forwardedTo', { label: picked.label }))
            onClose()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('forward.failed'))
        } finally {
            setSending(false)
        }
    }

    return (
        <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
            <DialogContent>
                <DialogTitle className="flex items-center gap-2">
                    <Forward className="size-4" /> {t('forward.title')}
                </DialogTitle>
                <SearchField autoFocus value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} placeholder={t('forward.searchPlaceholder')} />
                <Card size="none" className="max-h-56 overflow-y-auto p-1">
                    {shown.map((d) => {
                        const active = picked?.threadRootId === d.threadRootId && picked?.orgId === d.orgId && picked?.spaceId === d.spaceId
                        return (
                            <RowButton
                                key={`${d.orgId}/${d.spaceId}/${d.threadRootId ?? 'stream'}`}
                                type="button"
                                onClick={() => setPicked(d)}
                                selected={active}
                                className={cn(
                                    'flex items-center gap-2 px-2 py-1.5 text-sm',
                                    active && 'text-foreground',
                                )}
                            >
                                {d.kind === 'topic' ? (
                                    <Hash className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : (
                                    <MessagesSquare className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <span className="min-w-0 flex-1 truncate">{d.label}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">{d.sub}</span>
                            </RowButton>
                        )
                    })}
                    {shown.length === 0 && <div className="px-2 py-3 text-sm text-muted-foreground">{t('forward.noMatches')}</div>}
                </Card>
                <Textarea
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder={t('forward.notePlaceholder')}
                    rows={2}
                />
                <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
                    <Button size="sm" disabled={!picked || sending} onClick={() => void send()}>
                        {sending ? <Spinner size="sm" /> : t('forward.action')}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
