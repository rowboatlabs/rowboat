import type { ReactNode } from 'react'
import { BarChart3, BookOpen, ClipboardList, Code, Compass, GitPullRequest, LifeBuoy, Megaphone, Plus, Server, TrendingUp } from 'lucide-react'
import type { spaces } from '@x/shared'
import { AGENT_ROLES, AGENT_ROLE_LABEL_MAX } from '@x/shared/dist/spaces.js'
import type { AgentRoleState, RoleChoice } from '@/hooks/use-agent-role'
import { Input } from '@/components/kit/input'
import { RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { RoleColorSwatches, RoleLabel } from '@/components/spaces/role-label'
import { cn } from '@/lib/utils'

// Picking what a new agent does (2026-12-25, plans/agent-roles-onboarding.md):
// a preset fills in its description and personality and gives it a colored
// label beside its name; Custom starts blank, with a label of its owner's own.

const ICONS: Record<spaces.AgentRoleId, ReactNode> = {
    engineering: <Code className="size-[18px]" />,
    'code-review': <GitPullRequest className="size-[18px]" />,
    devops: <Server className="size-[18px]" />,
    product: <Compass className="size-[18px]" />,
    research: <BookOpen className="size-[18px]" />,
    data: <BarChart3 className="size-[18px]" />,
    growth: <Megaphone className="size-[18px]" />,
    sales: <TrendingUp className="size-[18px]" />,
    support: <LifeBuoy className="size-[18px]" />,
    'chief-of-staff': <ClipboardList className="size-[18px]" />,
}

/** Step one of the quick path: what will it do? Ten roles and Custom. */
export function RoleGrid({ value, onPick }: { value: RoleChoice | null; onPick: (choice: RoleChoice) => void }) {
    return (
        <div role="radiogroup" aria-label="Role" className="grid grid-cols-2 gap-2">
            {AGENT_ROLES.map((r) => (
                <RoleTile key={r.id} icon={ICONS[r.id]} name={r.name} blurb={r.blurb} selected={value === r.id} onClick={() => onPick(r.id)} />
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
export function RoleFields({ state, name, onChange, onPick }: {
    state: AgentRoleState
    /** The agent's name, for the preview. */
    name: string
    /** Given, the role shows as a chip whose Change goes back to the grid. */
    onChange?: () => void
    /** Without onChange, a select picks it; this fills the form in. */
    onPick?: (choice: RoleChoice | null) => void
}) {
    const { choice, preset, color, setColor, customLabel, setCustomLabel, role } = state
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
                    <span className="text-xs text-muted-foreground">Fills in its description and personality, and labels its messages.</span>
                </label>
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
            {choice && (
                <div className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium text-foreground">Label color</span>
                    <RoleColorSwatches value={color} onChange={setColor} />
                    <Card variant="soft" size="sm" aria-label="Preview" className="mt-1 flex items-center gap-2 text-sm">
                        <span className="font-bold">{name.trim() || 'Your agent'}</span>
                        {role ? <RoleLabel role={role} /> : <span className="text-xs text-muted-foreground">no label</span>}
                    </Card>
                </div>
            )}
        </div>
    )
}
