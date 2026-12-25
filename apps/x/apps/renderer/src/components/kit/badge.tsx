import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// The app's badges (2026-12-08, "standardised components" in rowboat): a
// short label beside something (an agent's kind, "Draft", a status) and a
// count. A badge takes its look from its variant and size; className carries
// layout only, which kit.test.ts enforces.
//
//   Badge   a label. `neutral` (muted fill) by default; `outline` for a quiet
//           status; `info` / `success` / `warning` / `danger` tinted by meaning;
//           `solid` for the one that must be seen; `role-<colour>` an agent's role label; `overlay` on a picture or
//           a video; `live` and `alert` solid in the voice and danger colours. `sm` sits in a line of 13px text, `md` beside 15px, `lg`
//           is a status chip of its own. `pill` rounds it fully.
//   Count   a number: unread, a tally on a tab.

const badgeVariants = cva(
    'inline-flex w-fit shrink-0 items-center justify-center gap-1 whitespace-nowrap font-medium leading-none [&_svg]:pointer-events-none [&_svg]:shrink-0',
    {
        variants: {
            variant: {
                neutral: 'bg-muted text-muted-foreground',
                outline: 'border border-border text-muted-foreground',
                info: 'bg-link/10 text-link',
                success: 'bg-success/10 text-success',
                warning: 'bg-warning/10 text-warning',
                danger: 'bg-destructive/10 text-destructive',
                solid: 'bg-foreground text-background',
                overlay: 'bg-scrim text-on-color',
                // Solid, for a signal that has to be seen even over a picture: live (sharing, now on) and alert (muted, recording).
                live: 'bg-voice text-on-color',
                alert: 'bg-destructive text-on-color',
                // An agent's role label (2026-12-25, agent roles), one per colour Harbor names: theme.css's wash and ink.
                'role-blue': 'bg-role-blue-wash text-role-blue-ink',
                'role-violet': 'bg-role-violet-wash text-role-violet-ink',
                'role-orange': 'bg-role-orange-wash text-role-orange-ink',
                'role-indigo': 'bg-role-indigo-wash text-role-indigo-ink',
                'role-teal': 'bg-role-teal-wash text-role-teal-ink',
                'role-cyan': 'bg-role-cyan-wash text-role-cyan-ink',
                'role-pink': 'bg-role-pink-wash text-role-pink-ink',
                'role-green': 'bg-role-green-wash text-role-green-ink',
                'role-amber': 'bg-role-amber-wash text-role-amber-ink',
                'role-slate': 'bg-role-slate-wash text-role-slate-ink',
                'role-red': 'bg-role-red-wash text-role-red-ink',
                'role-lime': 'bg-role-lime-wash text-role-lime-ink',
            },
            size: {
                sm: 'h-4 rounded-xs px-1 text-2xs [&_svg:not([class*="size-"])]:size-2.5',
                md: 'h-5 rounded-sm px-1.5 text-xs [&_svg:not([class*="size-"])]:size-3',
                lg: 'h-[22px] rounded-md px-2 text-sm [&_svg:not([class*="size-"])]:size-3.5',
            },
            pill: { true: 'rounded-full', false: '' },
        },
        defaultVariants: { variant: 'neutral', size: 'sm', pill: false },
    },
)

export function Badge({ className, variant, size, pill, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
    return <span data-slot="badge" className={cn(badgeVariants({ variant, size, pill }), className)} {...props} />
}

const countVariants = cva(
    'inline-flex shrink-0 items-center justify-center rounded-full font-semibold leading-none tabular-nums',
    {
        variants: {
            variant: {
                solid: 'bg-foreground text-background',
                muted: 'bg-muted text-muted-foreground',
                alert: 'bg-destructive text-on-color',
            },
            size: {
                sm: 'h-4 min-w-4 px-1 text-2xs',
                md: 'h-5 min-w-5 px-1.5 text-xs',
            },
        },
        defaultVariants: { variant: 'solid', size: 'sm' },
    },
)

/** A number in a pill; past `max` it shows `max+`. */
export function Count({ value, max = 99, className, variant, size, ...props }: Omit<ComponentProps<'span'>, 'children'> & VariantProps<typeof countVariants> & { value: number; max?: number }) {
    return (
        <span data-slot="count" className={cn(countVariants({ variant, size }), className)} {...props}>
            {value > max ? `${max}+` : value}
        </span>
    )
}
