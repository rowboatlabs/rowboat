import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { ScreenHeader } from '@/components/spaces/agent-tabs'
import { applyProfileUpdate } from '@/hooks/use-space-members'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { t, useI18n } from '@/i18n'

// An agent's description and personality (Harbor spec §4 Agent members,
// 2026-10-29). Both optional, both set by its owner, both readable by every
// org member. The description is one line wherever it is listed; the
// personality is what the agent reads before every request (Claude Code on
// this computer gets it as its system prompt). Describe → Write has a light
// Rowboat model draft the personality from a few words, for the owner to edit.
// Desktop only: the web app runs no models of its own.

export const INSTRUCTIONS_MAX = 4000
const DESCRIPTION_MAX = 128

export function PersonalityFields({ name, kind, title, onTitle, instructions, onInstructions, disabled = false }: {
    /** The agent's name and kind, so a written personality knows who it is for. */
    name: string
    kind?: string
    title: string
    onTitle: (title: string) => void
    instructions: string
    onInstructions: (instructions: string) => void
    disabled?: boolean
}) {
    const [brief, setBrief] = useState('')
    const [writing, setWriting] = useState(false)

    const { t: tr } = useI18n()
    const write = async () => {
        if (writing || !brief.trim()) return
        setWriting(true)
        try {
            const { instructions: written } = await window.ipc.invoke('spaces:writeAgentInstructions', { name, ...(kind ? { kind } : {}), brief: brief.trim() })
            onInstructions(written)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : tr('agentPersonality.writeFailed'))
        } finally {
            setWriting(false)
        }
    }

    return (
        <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">
                    {tr('tasks.description')} <span className="font-normal text-muted-foreground">{tr('agentPersonality.optionalParen')}</span>
                </span>
                <Input
                    value={title}
                    onChange={(e) => onTitle(e.target.value)}
                    placeholder={tr('agentPersonality.descPlaceholder')}
                    aria-label={tr('tasks.description')}
                    size="lg"
                    maxLength={DESCRIPTION_MAX}
                    disabled={disabled}
                />
                <span className="text-xs text-muted-foreground">{tr('agentPersonality.descHint')}</span>
            </label>
            <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">
                    {tr('atoms.personality')} <span className="font-normal text-muted-foreground">{tr('agentPersonality.optionalParen')}</span>
                </span>
                {LOCAL_RUNTIME && (
                    // Not a form: these fields sit inside the Add form, and forms don't nest. Enter writes.
                    <div className="flex items-center gap-2">
                        <Input
                            value={brief}
                            onChange={(e) => setBrief(e.target.value)}
                            placeholder={tr('agentPersonality.briefPlaceholder')}
                            aria-label={tr('agentPersonality.describeAria')}
                            size="md"
                            className="min-w-0 flex-1"
                            maxLength={1000}
                            disabled={disabled || writing}
                            onKeyDown={(e) => {
                                if (e.key !== 'Enter') return
                                e.preventDefault()
                                void write()
                            }}
                        />
                        <Button type="button" size="sm" variant="outline" disabled={disabled || writing || !brief.trim()} onClick={() => void write()}>
                            {writing ? <Spinner size="sm" /> : <Sparkles className="size-3.5" />}
                            {instructions.trim() ? tr('agentPersonality.rewrite') : tr('agentPersonality.write')}
                        </Button>
                    </div>
                )}
                <Textarea
                    value={instructions}
                    onChange={(e) => onInstructions(e.target.value)}
                    placeholder={tr('agentPersonality.instructionsPlaceholder')}
                    aria-label={tr('atoms.personality')}
                    size="sm"
                    className="min-h-28"
                    maxLength={INSTRUCTIONS_MAX}
                    disabled={disabled || writing}
                />
                <span className="flex justify-between gap-2 text-xs text-muted-foreground">
                    <span>{tr('agentPersonality.everyoneCanRead')}</span>
                    {instructions.length > INSTRUCTIONS_MAX - 500 && <span className="tabular-nums">{instructions.length} / {INSTRUCTIONS_MAX}</span>}
                </span>
            </div>
        </div>
    )
}

/** Save a new agent's description and personality, when the form had any. A failure doesn't undo the agent. */
export async function saveAgentProfile(orgId: string, agentId: string, profile: { title: string; instructions: string }): Promise<void> {
    const title = profile.title.trim()
    const instructions = profile.instructions.trim()
    if (!title && !instructions) return
    try {
        const { agent } = await window.ipc.invoke('spaces:setAgentProfile', { orgId, agentId, ...(title ? { title } : {}), ...(instructions ? { instructions } : {}) })
        applyProfileUpdate(orgId, agent)
    } catch (err) {
        toast.error(err instanceof Error ? t('agentPersonality.saveProfileFailedMsg', { msg: err.message }) : t('agentPersonality.saveProfileFailed'))
    }
}

/** On the agent's page: its owner edits both and saves; everyone else reads them. */
export function PersonalitySection({ orgId, agent, canEdit, onSaved }: { orgId: string; agent: spaces.Member; canEdit: boolean; onSaved?: () => Promise<void> }) {
    const { t: tr } = useI18n()
    const [title, setTitle] = useState(agent.title ?? '')
    const [instructions, setInstructions] = useState(agent.instructions ?? '')
    const [busy, setBusy] = useState(false)
    const dirty = title.trim() !== (agent.title ?? '') || instructions.trim() !== (agent.instructions ?? '')

    if (!canEdit) {
        return (
            <section aria-label={tr('agentPersonality.sectionTitle')} className="flex flex-col gap-2">
                <ScreenHeader title={tr('agentPersonality.sectionTitle')} />
                {agent.title ? <p className="text-sm text-foreground">{agent.title}</p> : <p className="text-sm text-muted-foreground">{tr('tasks.noDescription')}</p>}
                {agent.instructions ? (
                    <Card asChild variant="soft" size="sm">
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-sans text-sm leading-relaxed text-foreground">{agent.instructions}</pre>
                    </Card>
                ) : (
                    <p className="text-sm text-muted-foreground">{tr('agentPersonality.noPersonality')}</p>
                )}
            </section>
        )
    }

    const save = async () => {
        if (busy || !dirty) return
        setBusy(true)
        try {
            const { agent: updated } = await window.ipc.invoke('spaces:setAgentProfile', { orgId, agentId: agent.id, title, instructions })
            applyProfileUpdate(orgId, updated)
            setTitle(updated.title ?? '')
            setInstructions(updated.instructions ?? '')
            toast.success(tr('agentPersonality.savedToast'), { duration: 2000 })
            await onSaved?.()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : tr('agentPersonality.couldNotSave'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <section aria-label={tr('agentPersonality.sectionTitle')} className="flex flex-col gap-3">
            <ScreenHeader title={tr('agentPersonality.sectionTitle')} note={tr('agentPersonality.sectionNote')} />
            <PersonalityFields name={agent.displayName} {...(agent.agentKind ? { kind: agent.agentKind } : {})} title={title} onTitle={setTitle} instructions={instructions} onInstructions={setInstructions} disabled={busy} />
            <div className="flex justify-end gap-2">
                {dirty && (
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                            setTitle(agent.title ?? '')
                            setInstructions(agent.instructions ?? '')
                        }}
                    >
                        {tr('common.discard')}
                    </Button>
                )}
                <Button size="sm" aria-label={tr('agentPersonality.saveAria')} disabled={busy || !dirty} onClick={() => void save()}>
                    {busy && <Spinner size="sm" />} {tr('common.save')}
                </Button>
            </div>
        </section>
    )
}
