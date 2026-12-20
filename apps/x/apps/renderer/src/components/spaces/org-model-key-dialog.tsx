import { useEffect, useState } from 'react'
import type { spaces } from '@x/shared'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Input, NativeSelect } from '@/components/kit/input'
import { LoadingState } from '@/components/kit/page'

// The org's own OpenRouter key, for its admins (2026-12-20, Arjun: "each org
// can set its own OpenRouter key, and then they would skip the Rowboat
// billing"; Harbor core/model-key.ts). An admin pastes a key; Harbor checks
// it with OpenRouter, keeps it sealed and chooses a model the key reaches.
// From then on the space agents' model calls bill to the org's OpenRouter
// account. The key is never shown again, only its last characters; the model
// is changed here, from the models the key reaches, read each time this opens.

const AUTO = 'openrouter/auto'

const said = (err: unknown) => (err instanceof Error ? err.message : 'Please try again.')

export function OrgModelKeyDialog({ org, onClose }: { org: { id: string; name: string }; onClose: () => void }) {
    // undefined: loading; null: no key set.
    const [current, setCurrent] = useState<spaces.OrgModelKey | null>()
    const [models, setModels] = useState<spaces.OrgModel[]>()
    const [key, setKey] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')

    const loadModels = () => {
        window.ipc.invoke('spaces:listOrgModels', { orgId: org.id })
            .then((r) => setModels(r.models))
            .catch((err: unknown) => setError(`Could not read this key’s models. ${said(err)}`))
    }
    useEffect(() => {
        let live = true
        window.ipc.invoke('spaces:getOrgModelKey', { orgId: org.id })
            .then((r) => {
                if (!live) return
                setCurrent(r.modelKey ?? null)
                if (r.modelKey) loadModels()
            })
            .catch((err: unknown) => { if (live) { setCurrent(null); setError(`Could not read this setting. ${said(err)}`) } })
        return () => { live = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [org.id])

    const run = async (what: string, fn: () => Promise<void>) => {
        setBusy(true)
        setError('')
        try { await fn() } catch (err) { setError(`${what} ${said(err)}`) } finally { setBusy(false) }
    }
    const saveKey = () => run('Could not save the key.', async () => {
        const { modelKey } = await window.ipc.invoke('spaces:setOrgModelKey', { orgId: org.id, key: key.trim() })
        setCurrent(modelKey)
        setKey('')
        setModels(undefined)
        loadModels()
    })
    const changeModel = (model: string) => run('Could not change the model.', async () => {
        setCurrent((await window.ipc.invoke('spaces:setOrgModelKey', { orgId: org.id, model })).modelKey)
    })
    const remove = () => run('Could not remove the key.', async () => {
        await window.ipc.invoke('spaces:clearOrgModelKey', { orgId: org.id })
        setCurrent(null)
        setModels(undefined)
    })

    // The chosen model stays in the list even when the key's list hasn't come, or no longer has it.
    const options = current ? [...new Map([[AUTO, 'OpenRouter: Auto'], [current.model, current.model], ...(models ?? []).map((m) => [m.id, m.name] as const)])] : []

    return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
        <DialogContent>
            <DialogHeader>
                <DialogTitle>OpenRouter key</DialogTitle>
                <DialogDescription>
                    {current
                        ? `Space agents in ${org.name} run on this key and bill to your OpenRouter account. Web search still uses Rowboat credits.`
                        : `Add your own OpenRouter key and space agents in ${org.name} bill to your OpenRouter account instead of Rowboat credits.`}
                </DialogDescription>
            </DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            {current === undefined ? <LoadingState size="sm" /> : <fieldset disabled={busy} className="space-y-4 disabled:opacity-60">
                {current && <>
                    <p className="text-base">Key ending <span className="font-mono">{current.keyHint}</span></p>
                    <label className="block space-y-1 text-base font-medium">Model
                        <NativeSelect aria-label="Model" className="flex w-full" value={current.model} onChange={(e) => void changeModel(e.target.value)}>
                            {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                        </NativeSelect>
                    </label>
                </>}
                <label className="block space-y-1 text-base font-medium">{current ? 'Replace the key' : 'API key'}
                    <Input aria-label={current ? 'Replace the key' : 'API key'} type="password" autoComplete="off" placeholder="sk-or-v1-…"
                        value={key} onChange={(e) => setKey(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && key.trim()) void saveKey() }} />
                </label>
            </fieldset>}
            <DialogFooter>
                {current && <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove()}>Remove key</Button>}
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Close</Button>
                <Button type="button" disabled={busy || !key.trim()} onClick={() => void saveKey()}>{busy ? 'Saving…' : 'Save key'}</Button>
            </DialogFooter>
        </DialogContent>
    </Dialog>
}
