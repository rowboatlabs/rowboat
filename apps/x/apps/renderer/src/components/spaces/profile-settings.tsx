import { useState } from 'react'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { EditProfile } from './edit-profile'
import { useI18n } from '@/i18n'

export function ProfileSettings({ onClose }: { onClose: () => void }) {
    const { t } = useI18n()
    const { orgs } = useSpacesOrgs()
    const [selected, setSelected] = useState<string>()
    const org = orgs.find(o => o.id === selected) ?? (orgs.length === 1 ? orgs[0] : undefined)
    if (org) return <EditProfile key={org.id} orgId={org.id} orgName={org.name} onClose={onClose} />
    return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
        <DialogContent size="lg"><DialogHeader><DialogTitle>{t('account.editProfile')}</DialogTitle><DialogDescription>{t('account.chooseOrgProfile')}</DialogDescription></DialogHeader>
            {orgs.map(org => <Button key={org.id} variant="outline" className="justify-start" onClick={() => setSelected(org.id)}>{org.name}</Button>)}
            {!orgs.length && <p className="text-base text-muted-foreground">{t('account.joinOrgForProfile')}</p>}
        </DialogContent>
    </Dialog>
}
