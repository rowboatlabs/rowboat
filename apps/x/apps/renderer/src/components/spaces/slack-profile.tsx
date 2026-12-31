import { updateSlackSender } from '@/hooks/use-slack-sender'
import { useState } from 'react'
import type { spaces } from '@x/shared'
import { SlackIcon } from '@/components/onboarding/provider-icons'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/kit/dialog'
import { Button, TextButton } from '@/components/kit/button'
import { NativeSelect } from '@/components/kit/input'
import { MemberProfilePopover } from './atoms'
import { LoadingState } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// 2026-11-17: mapped author opens Rowboat; the separate mapping control retains source provenance.
export function SlackProfile({ message, orgId, selfMemberId, mappedMemberId, mappedName }: { message: spaces.Message; orgId?: string; selfMemberId?: string; mappedMemberId?: string | null; mappedName?: string }) {
    const { t } = useI18n()
    const source = message.author.slack!
    const [open, setOpen] = useState(false)
    const [members, setMembers] = useState<spaces.Member[]>([])
    const [linked, setLinked] = useState<string | null>(null)
    const [selected, setSelected] = useState('')
    const [busy, setBusy] = useState(false)
    const [loaded, setLoaded] = useState(false)
    const [error, setError] = useState('')
    const admin = members.some(m => m.id === selfMemberId && m.role === 'admin')
    const load = async () => {
        if (!orgId) return
        setOpen(true); setBusy(true); setLoaded(false); setError('')
        try {
            const [profile, roster] = await Promise.all([
                window.ipc.invoke('spaces:getSlackProfile', { orgId, spaceId: message.spaceId, messageId: message.id }),
                window.ipc.invoke('spaces:listOrgMembers', { orgId }),
            ])
            updateSlackSender(orgId, message, profile.memberId)
            setLinked(profile.memberId); setSelected(profile.memberId ?? ''); setMembers(roster.members); setLoaded(true)
        } catch (e) { setError(e instanceof Error ? e.message : t('slackProfile.loadFailed')) }
        finally { setBusy(false) }
    }
    const save = async () => {
        if (!orgId) return
        setBusy(true); setError('')
        try {
            const profile = await window.ipc.invoke('spaces:linkSlackProfile', { orgId, spaceId: message.spaceId, messageId: message.id, memberId: selected || null })
            setLinked(profile.memberId)
            updateSlackSender(orgId, message, profile.memberId)
        } catch (e) { setError(e instanceof Error ? e.message : t('slackProfile.saveFailed')) }
        finally { setBusy(false) }
    }
    return <>
        {mappedMemberId && <MemberProfilePopover id={mappedMemberId}>
            <TextButton variant="inherit" className="text-base font-bold leading-[22px]">{mappedName ?? t('slackProfile.rowboatMember')}</TextButton>
        </MemberProfilePopover>}
        <TextButton variant="inherit" disabled={!orgId} onClick={() => void load()} className="inline-flex items-center gap-1.5 text-base font-bold leading-[22px]">
            {!mappedMemberId && source.name}<SlackIcon className="size-3.5" /><span className="text-xs font-normal text-muted-foreground">{mappedMemberId ? t('slackProfile.senderMapping') : 'Slack'}</span>
        </TextButton>
        <Dialog open={open} onOpenChange={setOpen}><DialogContent size="lg">
            <DialogHeader><DialogTitle className="flex items-center gap-2"><SlackIcon className="size-5" />{source.name}</DialogTitle>
                {/* A mirrored channel's sender arrives live, not imported (harbor spec §8 Slack channels, 2026-12-10). */}
                <DialogDescription>{message.slackSource ? t('slackProfile.slackProfile') : t('slackProfile.importedProfile')} · {source.workspace}</DialogDescription></DialogHeader>
            <p className="text-xs text-muted-foreground">Slack ID: {source.userId}</p>
            {busy && <LoadingState size="sm" />}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {loaded && <>
                <p className="text-sm">{linked ? <>{t('slackProfile.linkedToPrefix')}<MemberProfilePopover id={linked}><TextButton variant="inherit" className="font-medium underline">{members.find(m => m.id === linked)?.displayName ?? t('slackProfile.rowboatProfile')}</TextButton></MemberProfilePopover></> : t('slackProfile.noneLinked')}</p>
                <p className="text-sm text-muted-foreground">{t('slackProfile.mappingDesc')}</p>
                {admin && <div className="space-y-3">
                    <label className="block text-sm">{t('slackProfile.rowboatProfile')}<NativeSelect aria-label={t('slackProfile.rowboatProfile')} className="mt-1 w-full" disabled={busy} value={selected} onChange={e => setSelected(e.target.value)}>
                        <option value="">{t('slackProfile.noLinkedOption')}</option>
                        {members.filter(m => m.kind === 'human' && !m.deactivatedAt && !m.removedAt).map(m => <option key={m.id} value={m.id}>{m.displayName}</option>)}
                    </NativeSelect></label>
                    <Button disabled={busy || selected === (linked ?? '')} onClick={() => void save()}>{t('slackProfile.saveLink')}</Button>
                </div>}
            </>}
        </DialogContent></Dialog>
    </>
}
