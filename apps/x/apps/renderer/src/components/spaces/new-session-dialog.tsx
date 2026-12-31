import { useState } from 'react'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { toast } from '@/components/kit/toast'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { invokeSpace } from '@/lib/spaces-invoke'
import { refreshMyThreads } from '@/lib/spaces-my-threads'
import { useI18n } from '@/i18n'

/**
 * A new session from the Sessions tab (2026-12-24, Arjun in rowboat: "a plus
 * button to create a new session right from the sessions sidebar … select
 * the channel and title and start it"). It posts what /session posts in a
 * channel (general-stream.tsx): a root with its title, marked in the same
 * post, then opens its thread so the work goes there.
 */
export function NewSessionDialog({ org, defaultSpaceId, onClose, onStarted }: {
    org: OrgWithSpaces
    /** The channel you are in, when it is one; else the first. */
    defaultSpaceId?: string
    onClose: () => void
    onStarted: (spaceId: string, rootMessageId: string) => void
}) {
    const channels = org.spaces.filter((s) => !s.archived).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const [spaceId, setSpaceId] = useState(() => channels.find((s) => s.id === defaultSpaceId)?.id ?? channels[0]?.id ?? '')
    const { t } = useI18n()
    const [title, setTitle] = useState('')
    const [pending, setPending] = useState(false)
    const ready = spaceId !== '' && title.trim() !== '' && !pending
    const start = async () => {
        const name = title.trim()
        if (!ready) return
        setPending(true)
        try {
            const res = await invokeSpace('spaces:postMessage', { orgId: org.id, spaceId, body: name, session: { title: name } })
            void refreshMyThreads(org.id)
            onStarted(spaceId, res.message.id)
            onClose()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('stream.startSessionFailed'))
            setPending(false)
        }
    }
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle>{t('newSession.title')}</DialogTitle>
                    <DialogDescription>{t('newSession.desc')}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void start() }}>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                        {t('newSession.channel')}
                        <Select value={spaceId} onValueChange={setSpaceId}>
                            <SelectTrigger aria-label={t('newSession.channel')} className="w-full"><SelectValue placeholder={t('newSession.pickChannel')} /></SelectTrigger>
                            <SelectContent>
                                {channels.map((s) => <SelectItem key={s.id} value={s.id}>#{s.name}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm font-medium">
                        {t('tasks.titleLabel')}
                        <Input autoFocus value={title} maxLength={200} placeholder={t('newSession.titlePlaceholder')} onChange={(e) => setTitle(e.target.value)} />
                    </label>
                    <DialogFooter className="gap-2 pt-1">
                        <Button type="button" variant="outline" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
                        <Button type="submit" size="sm" disabled={!ready}>{pending ? t('newSession.starting') : t('newSession.startBtn')}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
