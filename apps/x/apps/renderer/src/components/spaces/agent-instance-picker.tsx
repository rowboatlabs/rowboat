import { useState } from 'react'

import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Checkbox, Input } from '@/components/kit/input'
import { instanceLabel, kindInfo } from '@/lib/agent-kinds'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// Which Agent37 instance a new agent is (Harbor spec §8 Connectors, Agent37,
// 2026-10-05). An instance keeps its own memory and files, so a Rowboat agent
// is exactly one: the person picks one of the instances their key reaches, or
// creates one here. Either way the org's Harbor talks to Agent37 with the
// key being pasted (since 2026-11-02, so the web app can too), then the agent
// is added with the instance; the instance's template
// decides the agent's kind. Creating bills the person's Agent37 wallet, so it
// is never automatic, and its monthly model budget is asked for (Agent37's
// defaults to $0, which refuses every turn).

export interface FoundInstance {
    id: string
    name: string | null
    template: string
    status: string
    kind?: string
}

export type InstanceChoice =
    | { type: 'existing'; id: string; kind: string; name: string | null }
    | { type: 'new'; kind: string; monthlyBudgetUsd: number; autoSleep: boolean }

/** The smallest Agent37 shape per month (https://www.agent37.com/docs/agents-api/billing). */
const FROM_PER_MONTH = '$4.76'
const NEW_KINDS = ['hermes', 'openclaw']

export function InstancePicker({ orgId, credential, choice, onChoice, defaultKind = 'hermes' }: {
    orgId: string
    /** What a new instance runs until the person picks: the agent picked on the New agent list (2026-12-07). */
    defaultKind?: string
    /** The Agent37 key being pasted; the picker lists what it reaches. */
    credential: string
    choice: InstanceChoice | null
    onChoice: (choice: InstanceChoice | null) => void
}) {
    const { t } = useI18n()
    const [found, setFound] = useState<{ key: string; instances: FoundInstance[] } | null>(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [budget, setBudget] = useState('5')
    const key = credential.trim()
    // A different key reaches different instances: what was found is for the key it was found with.
    const instances = found?.key === key ? found.instances : null

    const find = async () => {
        if (!key || loading) return
        setLoading(true)
        setError(null)
        onChoice(null)
        try {
            const { instances: list } = await window.ipc.invoke('spaces:setupInstances', { orgId, connection: 'agent37', key })
            setFound({ key, instances: list })
            const usable = list.filter((i) => i.kind)
            if (usable.length === 1) onChoice({ type: 'existing', id: usable[0]!.id, kind: usable[0]!.kind!, name: usable[0]!.name })
            else if (usable.length === 0) onChoice({ type: 'new', kind: defaultKind, monthlyBudgetUsd: 5, autoSleep: true })
        } catch (err) {
            setFound(null)
            setError(err instanceof Error ? err.message : t('instancePicker.listFailed'))
        } finally {
            setLoading(false)
        }
    }

    const newChoice = choice?.type === 'new' ? choice : null
    const setNew = (patch: Partial<Extract<InstanceChoice, { type: 'new' }>>) =>
        onChoice({ type: 'new', kind: newChoice?.kind ?? defaultKind, monthlyBudgetUsd: newChoice?.monthlyBudgetUsd ?? (Number(budget) || 0), autoSleep: newChoice?.autoSleep ?? true, ...patch })

    return (
        <div className="mt-4 flex flex-col gap-1.5">
            <span className="text-sm font-medium text-foreground">{t('instancePicker.title')}</span>
            <span className="text-xs text-muted-foreground">
                {t('instancePicker.desc')}
            </span>
            {instances === null ? (
                <div className="flex items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => void find()} disabled={!key || loading}>
                        {loading && <Spinner size="sm" />}
                        {t('instancePicker.find')}
                    </Button>
                    {!key && <span className="text-xs text-muted-foreground">{t('instancePicker.pasteKeyFirst')}</span>}
                </div>
            ) : (
                <div role="radiogroup" aria-label={t('instancePicker.title')} className="flex flex-col gap-1">
                    {instances.map((i) => (
                        <RowButton
                            key={i.id}
                            role="radio"
                            aria-checked={choice?.type === 'existing' && choice.id === i.id}
                            aria-label={instanceLabel(i)}
                            selected={choice?.type === 'existing' && choice.id === i.id}
                            disabled={!i.kind}
                            onClick={() => i.kind && onChoice({ type: 'existing', id: i.id, kind: i.kind, name: i.name })}
                            className={cn(
                                'flex items-center justify-between gap-2 px-2.5 py-1.5 text-sm',
                                choice?.type === 'existing' && choice.id === i.id && 'font-medium',
                            )}
                        >
                            <span className="min-w-0 truncate">{instanceLabel(i)}</span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                                {i.kind ? `${kindInfo(i.kind).label} · ${i.status}` : t('instancePicker.notSupported', { template: i.template })}
                            </span>
                        </RowButton>
                    ))}
                    <RowButton
                        role="radio"
                        aria-checked={choice?.type === 'new'}
                        aria-label={t('instancePicker.newInstance')}
                        selected={choice?.type === 'new'}
                        onClick={() => setNew({})}
                        className={cn('px-2.5 py-1.5 text-sm', choice?.type === 'new' && 'font-medium')}
                    >
                        {t('instancePicker.newInstance')}
                    </RowButton>
                </div>
            )}
            {newChoice && (
                <Card size="sm" className="mt-1 flex flex-col gap-2">
                    <div role="radiogroup" aria-label={t('instancePicker.newRunsAria')} className="flex gap-1.5">
                        {NEW_KINDS.map((k) => (
                            <Button
                                key={k}
                                variant="outline"
                                size="sm"
                                role="radio"
                                aria-checked={newChoice.kind === k}
                                aria-label={kindInfo(k).label}
                                onClick={() => setNew({ kind: k })}
                            >
                                {kindInfo(k).label}
                            </Button>
                        ))}
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                        <span className="text-muted-foreground">{t('instancePicker.monthlyBudget')}</span>
                        <Input
                            value={budget}
                            onChange={(e) => {
                                setBudget(e.target.value)
                                const n = Number(e.target.value)
                                if (e.target.value.trim() !== '' && Number.isFinite(n) && n >= 0) setNew({ monthlyBudgetUsd: n })
                            }}
                            aria-label={t('instancePicker.monthlyBudgetAria')}
                            inputMode="decimal"
                            size="sm"
                            className="w-20"
                        />
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={newChoice.autoSleep} onChange={(e) => setNew({ autoSleep: e.target.checked })} aria-label={t('instancePicker.sleepWhenIdleAria')} />
                        {t('instancePicker.sleepWhenIdleLabel')}
                    </label>
                    <span className="text-xs text-muted-foreground">
                        {t('instancePicker.billingNote', { price: FROM_PER_MONTH })}
                    </span>
                </Card>
            )}
            {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
        </div>
    )
}
