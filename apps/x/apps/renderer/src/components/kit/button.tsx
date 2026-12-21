import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'

// The app's buttons (2026-12-08, "standardised components" in rowboat): one
// family, so a button of a kind looks and behaves the same wherever it is.
// Each sets its look through its variant and size, never through className,
// which carries layout only (margins, position, width, flex); kit.test.ts
// enforces it. A toggle says so with aria-pressed (a radio with aria-checked)
// and gets the selected look. All default to type="button": a button
// submits a form only when it says type="submit".
//
//   Button      a text action, with an optional icon
//   IconButton  an icon alone, always with a label (its accessible name); a hint goes in `tooltip`
//   TextButton  inline text that acts, like a link
//   RowButton   a clickable row or card: the hover, selected and focus states,
//               the row's own layout left to it
//   Pressable   the bare button under a bespoke surface (a call control, a
//               colour swatch, a calendar cell): the focus ring and nothing else

// Keyboard focus is a 2px ring at full strength (2026-12-08, kit buttons):
// shadcn's half-strength halo was under 3:1 against the page in both themes
// (1.9 light, 2.4 dark); this is 4.1 and 5.5, and as clear as the outline
// Spaces drew before.
// A button's hint is the kit's tooltip, never the browser's title (2026-12-08, "standardised
// components" in rowboat): one look and one delay for every hint in the app. A hint in
// words is also the button's aria-description, so a screen reader hears it without hovering.
function withTooltip(node: ReactElement, tooltip: ReactNode | undefined) {
    if (!tooltip) return node
    return (
        <Tooltip>
            <TooltipTrigger asChild>{node}</TooltipTrigger>
            <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
    )
}

const focus = 'outline-none focus-visible:ring-2 focus-visible:ring-ring'

const buttonVariants = cva(
    `inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-all ${focus} disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 aria-invalid:border-destructive`,
    {
        variants: {
            variant: {
                default: 'bg-primary text-primary-foreground hover:bg-primary/85',
                secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
                outline: 'border border-input bg-background text-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:bg-selected aria-pressed:text-foreground aria-checked:bg-selected aria-checked:text-foreground',
                ghost: 'font-normal text-ink-secondary hover:bg-accent hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground aria-checked:bg-selected aria-checked:text-foreground data-[state=open]:bg-accent',
                // Opaque on hover (2026-12-21): a 90%-alpha red let the sidebar's rows show through its unread pill.
                destructive: 'bg-destructive text-on-color hover:bg-[color-mix(in_srgb,var(--destructive)_90%,var(--background))]',
                'destructive-ghost': 'font-normal text-destructive hover:bg-destructive/10',
                // Floats over content that scrolls under it: a "jump to latest" pill.
                // Its hover mixes the accent tint into the raised fill (2026-12-21): bg-accent alone is
                // translucent, so the pill went see-through over whatever scrolls under it.
                overlay: 'bg-raised text-foreground shadow-md hover:bg-[color-mix(in_srgb,var(--foreground)_6%,var(--raised))]',
            },
            size: {
                xs: 'h-6 gap-1 px-2 text-sm has-[>svg]:px-1.5 [&_svg:not([class*="size-"])]:size-3',
                sm: 'h-7 gap-1.5 px-3 text-sm has-[>svg]:px-2.5 [&_svg:not([class*="size-"])]:size-3.5',
                default: 'h-8 px-3.5 text-base has-[>svg]:px-3',
                lg: 'h-9 px-5 text-base has-[>svg]:px-4',
                // The one action a whole screen is for: onboarding's sign-in, starting a huddle.
                xl: 'h-12 px-6 text-lg has-[>svg]:px-5 [&_svg:not([class*="size-"])]:size-5',
            },
            pill: { true: 'rounded-full', false: '' },
        },
        defaultVariants: { variant: 'default', size: 'default', pill: false },
    },
)

type ButtonProps = ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean; /** A hint on hover, in the kit's tooltip. */ tooltip?: ReactNode }

export function Button({ className, variant, size, pill, asChild = false, type, tooltip, ...props }: ButtonProps) {
    const Comp = asChild ? Slot.Root : 'button'
    return withTooltip(
        <Comp
            data-slot="button"
            {...(asChild ? {} : { type: type ?? 'button' })}
            aria-description={typeof tooltip === 'string' ? tooltip : undefined}
            className={cn(buttonVariants({ variant, size, pill }), className)}
            {...props}
        />,
        tooltip,
    )
}

const iconButtonVariants = cva(
    `inline-flex shrink-0 items-center justify-center transition-colors ${focus} disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0`,
    {
        variants: {
            variant: {
                ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground aria-checked:bg-selected aria-checked:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground',
                outline: 'border border-input bg-background text-ink-secondary hover:bg-accent hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground',
                secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80 aria-pressed:bg-selected aria-pressed:text-foreground',
                default: 'bg-primary text-primary-foreground hover:bg-primary/85',
                destructive: 'bg-destructive text-on-color hover:bg-destructive/90',
                'destructive-ghost': 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
                overlay: 'bg-background/90 text-muted-foreground shadow-sm ring-1 ring-border hover:text-foreground',
            },
            size: {
                // The × in a link preview's corner (2026-12-12, "make the x button a bit small" in rowboat).
                '2xs': 'size-4 rounded-xs [&_svg:not([class*="size-"])]:size-2.5',
                xs: 'size-5 rounded-xs [&_svg:not([class*="size-"])]:size-3',
                sm: 'size-6 rounded-md [&_svg:not([class*="size-"])]:size-3.5',
                md: 'size-7 rounded-md [&_svg:not([class*="size-"])]:size-4',
                lg: 'size-8 rounded-md [&_svg:not([class*="size-"])]:size-4',
                xl: 'size-9 rounded-lg [&_svg:not([class*="size-"])]:size-5',
            },
            round: { true: 'rounded-full', false: '' },
        },
        defaultVariants: { variant: 'ghost', size: 'md', round: false },
    },
)

type IconButtonProps = Omit<ComponentProps<'button'>, 'aria-label'> & VariantProps<typeof iconButtonVariants> & {
    /** What it does, in words: its accessible name. */
    label: string
    /** A hint on hover, in the kit's tooltip (many sit in a Tooltip already). */
    tooltip?: ReactNode
    asChild?: boolean
}

export function IconButton({ label, className, variant, size, round, asChild = false, type, tooltip, ...props }: IconButtonProps) {
    const Comp = asChild ? Slot.Root : 'button'
    return withTooltip(
        <Comp
            data-slot="icon-button"
            {...(asChild ? {} : { type: type ?? 'button' })}
            aria-label={label}
            aria-description={typeof tooltip === 'string' && tooltip !== label ? tooltip : undefined}
            className={cn(iconButtonVariants({ variant, size, round }), className)}
            {...props}
        />,
        tooltip,
    )
}

const textButtonVariants = cva(
    `inline rounded-xs text-left transition-colors ${focus} disabled:pointer-events-none disabled:opacity-50`,
    {
        variants: {
            variant: {
                link: 'text-link hover:underline underline-offset-4',
                muted: 'text-muted-foreground hover:text-foreground',
                destructive: 'text-destructive hover:underline underline-offset-4',
                inherit: 'hover:underline underline-offset-4',
                // A breadcrumb's part (2026-12-20, Files polish in rowboat): a quiet pill
                // that lights on hover, as Linear's crumbs do, rather than an underline.
                crumb: 'rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground',
            },
        },
        defaultVariants: { variant: 'link' },
    },
)

export function TextButton({ className, variant, type, tooltip, ...props }: ComponentProps<'button'> & VariantProps<typeof textButtonVariants> & { tooltip?: ReactNode }) {
    return withTooltip(<button data-slot="text-button" type={type ?? 'button'} aria-description={typeof tooltip === 'string' ? tooltip : undefined} className={cn(textButtonVariants({ variant }), className)} {...props} />, tooltip)
}

/** A clickable row or card. Its layout (flex, gap, padding) is the caller's; its states are the kit's. */
export function RowButton({ className, selected = false, type, ...props }: ComponentProps<'button'> & { selected?: boolean }) {
    return (
        <button
            data-slot="row-button"
            data-selected={selected || undefined}
            type={type ?? 'button'}
            className={cn(
                `w-full min-w-0 rounded-md text-left transition-colors ${focus} hover:bg-accent disabled:pointer-events-none disabled:opacity-50`,
                selected && 'bg-selected hover:bg-selected',
                className,
            )}
            {...props}
        />
    )
}

/** The bare button under a bespoke surface: the focus ring and type="button", nothing else. */
export function Pressable({ className, type, asChild = false, ...props }: ComponentProps<'button'> & { asChild?: boolean; children?: ReactNode }) {
    const Comp = asChild ? Slot.Root : 'button'
    return <Comp data-slot="pressable" {...(asChild ? {} : { type: type ?? 'button' })} className={cn(focus, className)} {...props} />
}
