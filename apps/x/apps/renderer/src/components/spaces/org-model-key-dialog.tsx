import { useEffect, useState } from 'react'
import type { spaces } from '@x/shared'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Input, NativeSelect } from '@/components/kit/input'
import { LoadingState } from '@/components/kit/page'
import { t, useI18n } from '@/i18n'

// The org's own OpenRouter key, for its admins (2026-12-20, Arjun: "each org
// can set its own OpenRouter key, and then they would skip the Rowboat
// billing"; Harbor core/model-key.ts). An admin pastes a key; Harbor checks
// it with OpenRouter, keeps it sealed and chooses a model the key reaches.
// From then on the space agents' model calls bill to the org's OpenRouter
// account. The key is never shown again, only its last characters; the model
// is changed here, from the models the key reaches, read each time this opens.

const AUTO = 'openrouter/auto'

const said = (err: unknown) => (err instanceof Error ? err.message : t('orgModelKey.tryAgain'))

export function OrgModelKeyDialog({ org, onClose }: { org: { id: string; name: string }; onClose: () => void }) {
    // undefined: loading; null: no key set.
    const { t: tr } = useI18n()
    const [current, setCurrent] = useState<spaces.OrgModelKey | null>()
    const [models, setModels] = useState<spaces.OrgModel[]>()
    const [key, setKey] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')

    const loadModels = () => {
        window.ipc.invoke('spaces:listOrgModels', { orgId: org.id })
            .then((r) => setModels(r.models))
            .catch((err: unknown) => setError(tr('orgModelKey.readModelsFailed', { msg: said(err) })))
    }
    useEffect(() => {
        let live = true
        window.ipc.invoke('spaces:getOrgModelKey', { orgId: org.id })
            .then((r) => {
                if (!live) return
                setCurrent(r.modelKey ?? null)
                if (r.modelKey) loadModels()
            })
            .catch((err: unknown) => { if (live) { setCurrent(null); setError(tr('orgModelKey.readSettingFailed', { msg: said(err) })) } })
        return () => { live = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [org.id])

    const run = async (what: string, fn: () => Promise<void>) => {
        setBusy(true)
        setError('')
        try { await fn() } catch (err) { setError(`${what} ${said(err)}`) } finally { setBusy(false) }
    }
    const saveKey = () => run(tr('orgModelKey.saveFailed'), async () => {
        const { modelKey } = await window.ipc.invoke('spaces:setOrgModelKey', { orgId: org.id, key: key.trim() })
        setCurrent(modelKey)
        setKey('')
        setModels(undefined)
        loadModels()
    })
    const changeModel = (model: string) => run(tr('orgModelKey.changeModelFailed'), async () => {
        setCurrent((await window.ipc.invoke('spaces:setOrgModelKey', { orgId: org.id, model })).modelKey)
    })
    const remove = () => run(tr('orgModelKey.removeFailed'), async () => {
        await window.ipc.invoke('spaces:clearOrgModelKey', { orgId: org.id })
        setCurrent(null)
        setModels(undefined)
    })

    // The chosen model stays in the list even when the key's list hasn't come, or no longer has it.
    const options = current ? [...new Map([[AUTO, tr('orgModelKey.autoOption')], [current.model, current.model], ...(models ?? []).map((m) => [m.id, m.name] as const)])] : []

    return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
        <DialogContent>
            <DialogHeader>
                <DialogTitle>{tr('orgModelKey.title')}</DialogTitle>
                <DialogDescription>
                    {current
                        ? tr('orgModelKey.descHasKey', { org: org.name })
                        : tr('orgModelKey.descNoKey', { org: org.name })}
                </DialogDescription>
            </DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            {current === undefined ? <LoadingState size="sm" /> : <fieldset disabled={busy} className="space-y-4 disabled:opacity-60">
                {current && <>
                    <p className="text-base">{tr('orgModelKey.keyEnding')}<span className="font-mono">{current.keyHint}</span></p>
                    <label className="block space-y-1 text-base font-medium">{tr('orgModelKey.model')}
                        <NativeSelect aria-label={tr('orgModelKey.model')} className="flex w-full" value={current.model} onChange={(e) => void changeModel(e.target.value)}>
                            {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                        </NativeSelect>
                    </label>
                </>}
                <label className="block space-y-1 text-base font-medium">{current ? tr('orgModelKey.replaceKey') : tr('orgModelKey.apiKey')}
                    <Input aria-label={current ? tr('orgModelKey.replaceKey') : tr('orgModelKey.apiKey')} type="password" autoComplete="off" placeholder="sk-or-v1-…"
                        value={key} onChange={(e) => setKey(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && key.trim()) void saveKey() }} />
                </label>
            </fieldset>}
            <DialogFooter>
                {current && <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove()}>{tr('orgModelKey.removeKey')}</Button>}
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tr('common.close')}</Button>
                <Button type="button" disabled={busy || !key.trim()} onClick={() => void saveKey()}>{busy ? tr('common.saving') : tr('orgModelKey.saveKey')}</Button>
            </DialogFooter>
        </DialogContent>
    </Dialog>
}
