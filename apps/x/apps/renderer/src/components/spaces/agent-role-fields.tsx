import { SpecializationFields } from './specialization-fields'
import { useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import type { spaces } from '@x/shared'
import { AGENT_ROLES, AGENT_ROLE_LABEL_MAX } from '@x/shared/dist/spaces.js'
import type { AgentRoleState, RoleChoice } from '@/hooks/use-agent-role'
import { Input } from '@/components/kit/input'
import { isDeparted, isRetiredAgent } from '@/lib/spaces-direct'
import { Switch } from '@/components/kit/switch'
import { capabilities } from './role-capabilities'
import { Button, RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { RoleColorSwatches, RoleLabel, RoleIcon } from '@/components/spaces/role-label'
import { cn } from '@/lib/utils'

// Picking what a new agent does (2026-12-25, plans/agent-roles-onboarding.md):
// a preset fills in its description and personality and gives it a colored
// label beside its name; Custom starts blank, with a label of its owner's own.

/** Step one of the quick path: what will it do? Ten roles and Custom. */
export function RoleGrid({ value, onPick }: { value: RoleChoice | null; onPick: (choice: RoleChoice) => void }) {
    return (
        <div role="radiogroup" aria-label="Role" className="grid grid-cols-2 gap-2">
            {AGENT_ROLES.map((r) => (
                <RoleTile key={r.id} icon={<RoleIcon preset={r.id} />} name={r.name} blurb={r.blurb} selected={value === r.id} onClick={() => onPick(r.id)} />
            ))}
            <RoleTile icon={<Plus className="size-[18px]" />} name="Custom" blurb="Start blank and write your own" selected={value === 'custom'} onClick={() => onPick('custom')} custom />
        </div>
    )
}

function RoleTile({ icon, name, blurb, selected, onClick, custom = false }: { icon: ReactNode; name: string; blurb: string; selected: boolean; onClick: () => void; custom?: boolean }) {
    // Drawn as the Add flow's other choices are (agent-onboarding ChoiceRow): the frame outside, the button within.
    return (
        <div className={cn('rounded-lg border transition-colors', custom && 'col-span-2 border-dashed', selected ? 'border-foreground/50 bg-accent ring-1 ring-foreground/20' : 'border-border hover:bg-accent')}>
            <RowButton role="radio" aria-checked={selected} aria-label={name} onClick={onClick} className="flex h-full items-start gap-2.5 px-3 py-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center text-ink-secondary">{icon}</span>
                <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{name}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{blurb}</span>
                </span>
            </RowButton>
        </div>
    )
}

/**
 * Its role on the name step, or above the personality on the other paths:
 * the role (a chip that goes back to the grid, or a select), a custom
 * label, the color, and a preview of the label beside its name.
 */
export function RoleFields({ state, name, onChange, onPick, profile }: {
    profile: {
        roster: readonly spaces.Member[]
        agentId?: string
        instructions: string
        setInstructions: (value: string) => void
        setTitle: (value: string) => void
    }
    state: AgentRoleState
    /** The agent's name, for the preview. */
    name: string
    /** Given, the role shows as a chip whose Change goes back to the grid. */
    onChange?: () => void
    /** Without onChange, a select picks it; this fills the form in. */
    onPick?: (choice: RoleChoice | null) => void
}) {
    const [sourceId, setSourceId] = useState('')
    const templates = profile.roster.filter(m => m.id !== profile.agentId && m.kind === 'agent' && !isDeparted(m) && !isRetiredAgent(m) && m.agentRole?.template && !m.agentRole.preset)
    const source = templates.find(m => m.id === sourceId)
    const { choice, preset, color, setColor, customLabel, setCustomLabel, role } = state
    const workflow = preset && capabilities[preset.id]
    const guidance = workflow && `${workflow[1]} — ${workflow[2]} Use ${workflow[0]} when available and authorized.`
    const expanded = [profile.instructions.trimEnd(), guidance].filter(Boolean).join('\n\n')
    return (
        <div className="flex flex-col gap-4">
            {onChange ? (
                <div>
                    <span className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-sm font-medium">
                        {preset ? preset.name : 'Custom role'}
                        <TextButton variant="muted" className="cursor-pointer font-normal underline" onClick={onChange}>Change</TextButton>
                    </span>
                </div>
            ) : (
                <label className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium text-foreground">
                        Role <span className="font-normal text-muted-foreground">(optional)</span>
                    </span>
                    <Select value={choice ?? 'none'} onValueChange={(v) => onPick?.(v === 'none' ? null : (v as RoleChoice))}>
                        <SelectTrigger aria-label="Role" size="lg" className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="none">No role</SelectItem>
                            {AGENT_ROLES.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                            <SelectItem value="custom">Custom</SelectItem>
                        </SelectContent>
                    </Select>
                    <span className="text-xs text-muted-foreground">Labels its messages and lets people mention this role.</span>
                </label>
            )}
            {templates.length > 0 && (!onChange || choice === 'custom') && (
                <div className="flex flex-col gap-2">
                    <Select value={sourceId} onValueChange={setSourceId}>
                        <SelectTrigger aria-label="Shared role templates"><SelectValue placeholder="Use a shared role template" /></SelectTrigger>
                        <SelectContent>
                            {templates.map(m => <SelectItem key={m.id} value={m.id}>{m.agentRole?.label} · {m.displayName}</SelectItem>)}
                        </SelectContent>
                    </Select>
                    {source?.agentRole && (
                        <Card variant="soft" size="sm" className="space-y-2 text-sm">
                            <RoleLabel role={source.agentRole} description={source.title} />
                            <p>{source.title || 'No description'}</p>
                            <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{source.instructions || 'No personality'}</p>
                            <Button size="sm" variant="outline" onClick={() => {
                                state.reset({ label: source.agentRole!.label, color: source.agentRole!.color, specializations: source.agentRole!.specializations })
                                profile.setTitle(source.title ?? '')
                                profile.setInstructions(source.instructions ?? '')
                                setSourceId('')
                            }}>Replace role, description and personality</Button>
                        </Card>
                    )}
                </div>
            )}
            {choice === 'custom' && (
                <label className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium text-foreground">
                        Role label <span className="font-normal text-muted-foreground">(optional)</span>
                    </span>
                    <Input value={customLabel} onChange={(e) => setCustomLabel(e.target.value)} placeholder="e.g. Meme Lord" aria-label="Role label" size="lg" maxLength={AGENT_ROLE_LABEL_MAX} />
                    <span className="text-xs text-muted-foreground">Shown next to its name on every message.</span>
                </label>
            )}
            {role && <SpecializationFields key={choice} role={role} onChange={state.setSpecializations} />}
            {choice && (
                <div className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium text-foreground">Label color</span>
                    <RoleColorSwatches value={color} onChange={setColor} />
                    <Card variant="soft" size="sm" aria-label="Preview" className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-bold">{name.trim() || 'Your agent'}</span>
                        {role ? <RoleLabel role={role} /> : <span className="text-xs text-muted-foreground">no label</span>}
                    </Card>
                </div>
            )}
            {choice === 'custom' && role && (
                <label className="flex items-start gap-3 text-sm">
                    <Switch checked={state.template} onCheckedChange={state.setTemplate} aria-label="Share as role template" />
                    <span>Share as role template
                        <span className="block text-xs text-muted-foreground">Others in this organization can copy this agent’s saved role, description and personality. Future edits only affect new copies.</span>
                    </span>
                </label>
            )}
            {workflow && guidance && (
                <Card variant="soft" size="sm" className="space-y-2 text-sm">
                    <p className="font-medium">{workflow[1]}</p>
                    <p>{workflow[2]}</p>
                    <p className="text-xs text-muted-foreground">Suggested tools · {workflow[0]}. Access depends on the agent’s connections.</p>
                    <Button size="sm" variant="outline" disabled={expanded.length > 4000 || profile.instructions.includes(guidance)}
                        onClick={() => profile.setInstructions(expanded)}>
                        {profile.instructions.includes(guidance) ? 'Skill added' : expanded.length > 4000 ? 'Personality too long to add skill' : 'Add skill to personality'}
                    </Button>
                </Card>
            )}
        </div>
    )
}
