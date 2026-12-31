import { sameAgentRole } from '@x/shared/dist/spaces.js'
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
import { RoleFields } from '@/components/spaces/agent-role-fields'
import { useAgentRole } from '@/hooks/use-agent-role'
import { RoleLabel } from '@/components/spaces/role-label'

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

    const write = async () => {
        if (writing || !brief.trim()) return
        setWriting(true)
        try {
            const { instructions: written } = await window.ipc.invoke('spaces:writeAgentInstructions', { name, ...(kind ? { kind } : {}), brief: brief.trim() })
            onInstructions(written)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Couldn’t write the personality')
        } finally {
            setWriting(false)
        }
    }

    return (
        <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">
                    Description <span className="font-normal text-muted-foreground">(optional)</span>
                </span>
                <Input
                    value={title}
                    onChange={(e) => onTitle(e.target.value)}
                    placeholder="e.g. Reviews pull requests and runs the tests"
                    aria-label="Description"
                    size="lg"
                    maxLength={DESCRIPTION_MAX}
                    disabled={disabled}
                />
                <span className="text-xs text-muted-foreground">One line, shown on its card and profile.</span>
            </label>
            <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">
                    Personality <span className="font-normal text-muted-foreground">(optional)</span>
                </span>
                {LOCAL_RUNTIME && (
                    // Not a form: these fields sit inside the Add form, and forms don't nest. Enter writes.
                    <div className="flex items-center gap-2">
                        <Input
                            value={brief}
                            onChange={(e) => setBrief(e.target.value)}
                            placeholder="Describe it, e.g. a terse reviewer that always runs the tests"
                            aria-label="Describe its personality"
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
                            {instructions.trim() ? 'Rewrite' : 'Write'}
                        </Button>
                    </div>
                )}
                <Textarea
                    value={instructions}
                    onChange={(e) => onInstructions(e.target.value)}
                    placeholder={'How it should behave. It reads this before every request.\nYou are Scout, the team’s reviewer. Be brief…'}
                    aria-label="Personality"
                    size="sm"
                    className="min-h-28"
                    maxLength={INSTRUCTIONS_MAX}
                    disabled={disabled || writing}
                />
                <span className="flex justify-between gap-2 text-xs text-muted-foreground">
                    <span>Everyone in the server can read it.</span>
                    {instructions.length > INSTRUCTIONS_MAX - 500 && <span className="tabular-nums">{instructions.length} / {INSTRUCTIONS_MAX}</span>}
                </span>
            </div>
        </div>
    )
}

// 2026-12-28, specialization rollout. Older Harbor versions accept profile
// writes but strip unfamiliar role fields from the response.
function checkSpecializations(requested?: spaces.AgentRole, saved?: spaces.AgentRole) {
    if (requested?.specializations?.length && !saved?.specializations?.length) {
        toast.error('Specializations weren’t saved. Update Harbor and try again.')
        return false
    }
    return true
}

/** Save a new agent's description and personality, when the form had any. A failure doesn't undo the agent. */
export async function saveAgentProfile(orgId: string, agentId: string, profile: { title: string; instructions: string; agentRole?: spaces.AgentRole }): Promise<void> {
    const title = profile.title.trim()
    const instructions = profile.instructions.trim()
    if (!title && !instructions && !profile.agentRole) return
    try {
        const { agent } = await window.ipc.invoke('spaces:setAgentProfile', {
            orgId,
            agentId,
            ...(title ? { title } : {}),
            ...(instructions ? { instructions } : {}),
            // Its role label (2026-12-25, agent roles), picked on the Add form.
            ...(profile.agentRole ? { agentRole: profile.agentRole } : {}),
        })
        applyProfileUpdate(orgId, agent)
        checkSpecializations(profile.agentRole, agent.agentRole)
    } catch (err) {
        toast.error(err instanceof Error ? `Added, but its personality wasn’t saved: ${err.message}` : 'Added, but its personality wasn’t saved')
    }
}

/** On the agent's page: its owner edits both and saves; everyone else reads them. */
export function PersonalitySection({ orgId, agent, canEdit, onSaved, roster }: { roster: readonly spaces.Member[]; orgId: string; agent: spaces.Member; canEdit: boolean; onSaved?: () => Promise<void> }) {
    const [title, setTitle] = useState(agent.title ?? '')
    const [instructions, setInstructions] = useState(agent.instructions ?? '')
    const [busy, setBusy] = useState(false)
    // Its role label (2026-12-25, agent roles): changed here, it shows everywhere at once.
    const role = useAgentRole(agent.agentRole)
    const roleChanged = !sameAgentRole(role.role, agent.agentRole)
    const dirty = title.trim() !== (agent.title ?? '') || instructions.trim() !== (agent.instructions ?? '') || roleChanged
    // A preset picked here offers its text, and never replaces what is written without asking.
    const offersTemplate = role.preset && (title.trim() !== role.preset.title || instructions.trim() !== role.preset.instructions)

    if (!canEdit) {
        return (
            <section aria-label="Description and personality" className="flex flex-col gap-2">
                <ScreenHeader title="Role, description and personality" />
                {agent.agentRole && <p className="flex items-center gap-2 text-sm text-muted-foreground">Role <RoleLabel description={agent.title} role={agent.agentRole} /></p>}
                {agent.title ? <p className="text-sm text-foreground">{agent.title}</p> : <p className="text-sm text-muted-foreground">No description.</p>}
                {agent.instructions ? (
                    <Card asChild variant="soft" size="sm">
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-sans text-sm leading-relaxed text-foreground">{agent.instructions}</pre>
                    </Card>
                ) : (
                    <p className="text-sm text-muted-foreground">No personality set.</p>
                )}
            </section>
        )
    }

    const save = async () => {
        if (busy || !dirty) return
        setBusy(true)
        try {
            const { agent: updated } = await window.ipc.invoke('spaces:setAgentProfile', { orgId, agentId: agent.id, title, instructions, ...(roleChanged ? { agentRole: role.role ?? null } : {}) })
            applyProfileUpdate(orgId, updated)
            setTitle(updated.title ?? '')
            setInstructions(updated.instructions ?? '')
            if (checkSpecializations(role.role, updated.agentRole)) {
                role.reset(updated.agentRole)
                toast.success('Saved. It applies from the next mention.', { duration: 2000 })
            }
            await onSaved?.()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Couldn’t save')
        } finally {
            setBusy(false)
        }
    }

    return (
        <section aria-label="Description and personality" className="flex flex-col gap-3">
            <ScreenHeader title="Role, description and personality" note="It reads its personality before every request. Changes apply from the next mention." />
            <RoleFields profile={{ roster, agentId: agent.id, instructions, setInstructions, setTitle }} state={role} name={agent.displayName} onPick={role.pick} />
            {offersTemplate && (
                <div>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                            setTitle(role.preset!.title)
                            setInstructions(role.preset!.instructions)
                        }}
                    >
                        Use the {role.preset!.name} description and personality
                    </Button>
                </div>
            )}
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
                            role.reset(agent.agentRole)
                        }}
                    >
                        Discard
                    </Button>
                )}
                <Button size="sm" aria-label="Save description and personality" disabled={busy || !dirty} onClick={() => void save()}>
                    {busy && <Spinner size="sm" />} Save
                </Button>
            </div>
        </section>
    )
}
