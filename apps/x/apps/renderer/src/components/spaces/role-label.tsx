import type { spaces } from '@x/shared'
import { agentRolePreset, ROLE_COLORS } from '@x/shared/dist/spaces.js'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/kit/hover-card'
import { capabilities } from './role-capabilities'
import { Check, Tags, BarChart3, BookOpen, ClipboardList, Code, Compass, GitPullRequest, LifeBuoy, Megaphone, Server, TrendingUp, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/kit/badge'
import { Pressable } from '@/components/kit/button'
import { cn } from '@/lib/utils'

// Agent roles (2026-12-25, harbor protocol agent-roles.ts; plans/agent-roles-onboarding.md):
// the colored label beside an agent's name. Harbor stores a color's name, never
// its value; theme.css gives each name its hue, wash and ink in both themes,
// and the kit's Badge draws the label in them. Literal classes, so Tailwind sees them.

const SWATCH: Record<spaces.RoleColor, string> = {
    blue: 'bg-role-blue',
    violet: 'bg-role-violet',
    orange: 'bg-role-orange',
    indigo: 'bg-role-indigo',
    teal: 'bg-role-teal',
    cyan: 'bg-role-cyan',
    pink: 'bg-role-pink',
    green: 'bg-role-green',
    amber: 'bg-role-amber',
    slate: 'bg-role-slate',
    red: 'bg-role-red',
    lime: 'bg-role-lime',
}

const ICONS: Record<spaces.AgentRoleId, LucideIcon> = {
    engineering: Code,
    'code-review': GitPullRequest,
    devops: Server,
    product: Compass,
    research: BookOpen,
    data: BarChart3,
    growth: Megaphone,
    sales: TrendingUp,
    support: LifeBuoy,
    'chief-of-staff': ClipboardList,
}

export function RoleIcon({ preset }: { preset?: spaces.AgentRoleId }) {
    const Icon = preset ? ICONS[preset] : Tags
    return <Icon aria-hidden className="size-[1em]" />
}

export function RoleLabel({ role, description, className }: { role: spaces.AgentRole | undefined; description?: string; className?: string }) {
    if (!role) return null
    const preset = role.preset && agentRolePreset(role.preset)
    const workflow = role.preset && capabilities[role.preset]
    return (
        <>
            <HoverCard openDelay={300}>
                <HoverCardTrigger asChild>
                    <Badge data-role-color={role.color} variant={`role-${role.color}`} size="md" className={cn('max-w-40 self-center truncate', className)}>
                        <RoleIcon preset={role.preset} />{role.label}
                    </Badge>
                </HoverCardTrigger>
                <HoverCardContent className="space-y-2 text-sm">
                    <p className="flex items-center gap-2 font-medium"><RoleIcon preset={role.preset} />{role.label}</p>
                    <p className="break-words text-muted-foreground">{description || preset?.title || 'Custom agent role'}</p>
                    {!!role.specializations?.length && <p className="break-words">{role.specializations.join(' · ')}</p>}
                    {workflow && <p>Suggested tools · {workflow[0]}</p>}
                    <p className="text-xs text-muted-foreground">Select @{role.label} from the mention menu to choose an agent with this role.</p>
                </HoverCardContent>
            </HoverCard>
            {role.specializations?.map(label => (
                <Badge key={label} variant={`role-${role.color}`} size="sm" style={{ backgroundColor: `color-mix(in oklab, var(--role-${role.color}) 9%, var(--background))` }} title={label} className="max-w-32 shrink self-center overflow-hidden">
                    <span className="truncate">{label}</span>
                </Badge>
            ))}
        </>
    )
}

/** The twelve colors to pick a label's from. */
export function RoleColorSwatches({ value, onChange, disabled = false }: { value: spaces.RoleColor; onChange: (color: spaces.RoleColor) => void; disabled?: boolean }) {
    return (
        <div role="radiogroup" aria-label="Label color" className="flex flex-wrap gap-2">
            {ROLE_COLORS.map((color) => (
                // Exception (kit/button): the swatch is the colour itself, a filled square with no label to draw.
                <Pressable
                    key={color}
                    role="radio"
                    aria-checked={value === color}
                    aria-label={color}
                    title={color}
                    disabled={disabled}
                    onClick={() => onChange(color)}
                    className={cn(
                        'flex size-6 items-center justify-center rounded-md transition-shadow',
                        SWATCH[color],
                        value === color ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background' : 'hover:ring-1 hover:ring-ring',
                    )}
                >
                    {value === color && <Check className="size-3 text-on-color" />}
                </Pressable>
            ))}
        </div>
    )
}
