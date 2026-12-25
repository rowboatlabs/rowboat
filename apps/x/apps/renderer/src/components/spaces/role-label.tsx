import type { spaces } from '@x/shared'
import { ROLE_COLORS } from '@x/shared/dist/spaces.js'
import { Check } from 'lucide-react'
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

/** An agent's role, beside its name. Nothing for an agent without one. */
export function RoleLabel({ role, className }: { role: spaces.AgentRole | undefined; className?: string }) {
    if (!role) return null
    return (
        <Badge data-role-color={role.color} variant={`role-${role.color}`} size="md" className={cn('max-w-40 self-center truncate', className)}>
            {role.label}
        </Badge>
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
