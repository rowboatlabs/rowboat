import { useState } from 'react'
import type { spaces } from '@x/shared'
import { SectionTitle } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { toast } from '@/components/kit/toast'
import { useI18n } from '@/i18n'

// Super agents (Harbor spec §4 Agent members, 2026-11-02): an admin lets an
// agent create agents to hand work to, which belong to its owner; the owner
// fills in anything secret on a card in the thread. Per agent, two plain
// switches (named in Arjun's words, 2026-11-02): ask permission before
// creating, and before deleting one it created. Everyone else reads them.

type Setting = { askBeforeCreate: boolean; askBeforeDelete: boolean }
const DEFAULT: Setting = { askBeforeCreate: true, askBeforeDelete: true }
const CREATE_LABEL = 'Ask permission before creating agents'
const DELETE_LABEL = 'Ask permission before deleting agents it creates'

export function SuperAgentSection({ orgId, agent, isAdmin, ownerName, onChanged }: {
    orgId: string
    agent: spaces.Member
    isAdmin: boolean
    ownerName: string
    onChanged: () => Promise<void>
}) {
    const { t } = useI18n()
    const createLabel = t('agentSuper.createLabel')
    const deleteLabel = t('agentSuper.deleteLabel')
    const [busy, setBusy] = useState(false)
    const current: Setting | null = agent.superAgent ? { askBeforeCreate: agent.superAgent.askBeforeCreate, askBeforeDelete: agent.superAgent.askBeforeDelete } : null
    const save = async (next: Setting | null) => {
        if (busy) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:setAgentSuper', { orgId, agentId: agent.id, superAgent: next })
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentSuper.changeFailed'))
        } finally {
            setBusy(false)
        }
    }

    const intro = t('agentSuper.intro', { owner: ownerName })
    if (!isAdmin) {
        if (!current) return null
        return (
            <div className="flex flex-col gap-0.5">
                <SectionTitle as="h3" size="sm">{t('agentSuper.title')}</SectionTitle>
                <p className="text-sm leading-snug text-muted-foreground">{intro}</p>
                <ul className="mt-1 flex flex-col gap-0.5 text-sm text-foreground">
                    <li>{createLabel}: {current.askBeforeCreate ? t('agentSuper.on') : t('agentSuper.off')}</li>
                    <li>{deleteLabel}: {current.askBeforeDelete ? t('agentSuper.on') : t('agentSuper.off')}</li>
                </ul>
            </div>
        )
    }
    return (
        <div className="flex flex-col gap-2">
            <Toggle label={t('agentSuper.title')} note={intro} checked={current !== null} disabled={busy} onChange={(on) => void save(on ? DEFAULT : null)} />
            {current && (
                <div className="ml-1 flex flex-col gap-2 border-l border-border pl-3">
                    <Toggle label={createLabel} checked={current.askBeforeCreate} disabled={busy} onChange={(on) => void save({ ...current, askBeforeCreate: on })} />
                    <Toggle label={deleteLabel} checked={current.askBeforeDelete} disabled={busy} onChange={(on) => void save({ ...current, askBeforeDelete: on })} />
                </div>
            )}
        </div>
    )
}

function Toggle({ label, note, checked, disabled, onChange }: { label: string; note?: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
    return (
        <label className="flex items-start justify-between gap-3">
            <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-base font-semibold text-foreground">{label}</span>
                {note && <span className="text-sm leading-snug text-muted-foreground">{note}</span>}
            </span>
            <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />
        </label>
    )
}
