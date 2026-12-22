import type { ComponentProps } from 'react'
import { Slot } from 'radix-ui'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// The app's cards (2026-12-08, "standardised components" in rowboat): a
// framed surface that groups things on the page. Its look comes from its
// variant, size and tone, after DESIGN_LANGUAGE.md's radii and elevation:
// a card in a list is rounded-lg, a settings group rounded-xl, and what
// floats is rounded-2xl with shadow-lg and no border. className carries
// layout only (width, margins, flex or grid inside), which kit.test.ts enforces.
//
//   outline   the card surface with a hairline: the everyday card (default). In the dark
//             theme card is a step up from the page and matches a dialog, so a card never sinks
//   soft      the faint fill (fill-soft) with a hairline: a quieter group, a preview
//   floating  the popover surface, lifted: a panel over the page
//   toolbar   a row of actions that shows on hover: raised, shadow-md, rounded-lg
//   tone      a callout's meaning: info, success, warning, danger (tints the
//             border and the fill of outline and soft cards)
//   size      sm (p-3) and md (p-4) are cards in a list, lg (p-5) a settings group;
//             none leaves the padding to the card's own rows
//   interactive  hover feedback for a card that opens something
//   lifted    shadow-sm, for a card you can drag

const cardVariants = cva('min-w-0 border', {
    variants: {
        variant: {
            outline: 'border-border bg-card',
            soft: 'border-border bg-fill-soft',
            floating: 'border-transparent bg-popover text-popover-foreground shadow-lg',
            // A row of actions that shows on hover (DESIGN_LANGUAGE.md, Spaces' hover toolbar): raised, shadow-md, rounded-lg.
            toolbar: 'border-transparent bg-raised shadow-md',
        },
        size: {
            none: 'rounded-lg',
            sm: 'rounded-lg p-3',
            md: 'rounded-lg p-4',
            lg: 'rounded-xl p-5',
        },
        // A card that opens something answers the pointer; one you can drag sits a step up (DESIGN_LANGUAGE.md §4).
        // Its hover fill is per variant, below.
        interactive: { true: 'cursor-pointer transition-colors hover:border-foreground/20', false: '' },
        lifted: { true: 'shadow-sm', false: '' },
        tone: {
            none: '',
            info: 'border-link/30 bg-link/5',
            success: 'border-success/30 bg-success/5',
            warning: 'border-warning/40 bg-warning/10',
            danger: 'border-destructive/30 bg-destructive/5',
        },
    },
    compoundVariants: [
        { variant: 'floating', class: 'rounded-2xl' },
        // The hover tint is mixed into the card's own fill (2026-12-22): bg-accent is a
        // translucent tint, so swapping it in let the page show through, and a notify
        // toast went see-through the moment you pointed at it to open it.
        { interactive: true, variant: 'outline', class: 'hover:bg-[color-mix(in_srgb,var(--foreground)_3%,var(--card))]' },
        { interactive: true, variant: 'soft', class: 'hover:bg-[color-mix(in_srgb,var(--foreground)_3%,var(--fill-soft))]' },
        { interactive: true, variant: 'floating', class: 'hover:bg-[color-mix(in_srgb,var(--foreground)_4%,var(--popover))]' },
        { interactive: true, variant: 'toolbar', class: 'hover:bg-[color-mix(in_srgb,var(--foreground)_4%,var(--raised))]' },
    ],
    defaultVariants: { variant: 'outline', size: 'md', tone: 'none', interactive: false, lifted: false },
})

export function Card({ className, variant, size, tone, interactive, lifted, asChild = false, ...props }: ComponentProps<'div'> & VariantProps<typeof cardVariants> & { asChild?: boolean }) {
    const Comp = asChild ? Slot.Root : 'div'
    return <Comp data-slot="card" className={cn(cardVariants({ variant, size, tone, interactive, lifted }), className)} {...props} />
}
