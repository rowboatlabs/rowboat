import type { ComponentProps, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

// How a page is put together (2026-12-08, "standardised components" in
// rowboat): the same header on every page, the same few heading sizes, the
// same empty state and the same spinner. The page header is the Spaces pages'
// (page-shell.tsx, 2026-10-21), which Agents, Activity and Files already shared.
// className carries layout only; kit.test.ts enforces it.
//
//   PageHeader    a page's title (text-3xl), its count, one line on what the page
//                 is, and the buttons at its right
//   SectionTitle  a heading inside a page: lg (text-2xl) a detail pane's title, md (text-lg) a section, sm (text-base) a
//                 group in a card or a dialog, label (text-xs, muted) a small label;
//                 tone muted or destructive for its state
//   EmptyState    what a page or a list shows with nothing in it: an icon in a soft
//                 tile, one line, an optional line under it and an action
//   Spinner       work in progress, sized like the icon it stands in for

export function PageHeader({ title, count, description, actions, className }: {
    title: ReactNode
    count?: number
    description?: ReactNode
    /** Buttons at the title's right. */
    actions?: ReactNode
    className?: string
}) {
    return (
        <header data-slot="page-header" className={cn('flex flex-wrap items-end justify-between gap-4', className)}>
            <div className="min-w-0">
                <h1 className="flex items-baseline gap-2.5 text-3xl font-semibold tracking-tight text-foreground">
                    {title}
                    {count !== undefined && <span className="text-lg font-normal tabular-nums text-muted-foreground">{count}</span>}
                </h1>
                {description && <p className="mt-1 text-base text-ink-secondary">{description}</p>}
            </div>
            {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
    )
}

const sectionTitle = cva('min-w-0', {
    variants: {
        size: {
            // A detail pane's own title (a task, an event): text-2xl, the doc's dialog and section title size.
            lg: 'text-2xl font-semibold leading-tight tracking-tight text-foreground',
            md: 'text-lg font-semibold tracking-tight text-foreground',
            sm: 'text-base font-semibold text-foreground',
            // Sentence case at a muted ink, never uppercased (DESIGN_LANGUAGE.md §2).
            label: 'text-xs font-medium text-muted-foreground',
        },
        // A heading's state: a finished task is muted, a danger zone destructive.
        tone: {
            default: '',
            muted: 'text-muted-foreground',
            destructive: 'text-destructive',
        },
    },
    defaultVariants: { size: 'md', tone: 'default' },
})

export function SectionTitle({ as: Tag = 'h2', size, tone, className, ...props }: ComponentProps<'h2'> & VariantProps<typeof sectionTitle> & { as?: 'h2' | 'h3' | 'h4' }) {
    return <Tag data-slot="section-title" className={cn(sectionTitle({ size, tone }), className)} {...props} />
}

export function EmptyState({ icon, title, children, action, align = 'start', className }: {
    icon?: ReactNode
    title: ReactNode
    /** One more line: what to do. */
    children?: ReactNode
    action?: ReactNode
    /** `start` lines up with the page's column; `center` sits in the middle of a pane. */
    align?: 'start' | 'center'
    className?: string
}) {
    return (
        <div data-slot="empty-state" className={cn('flex flex-col py-12', align === 'center' ? 'items-center px-6 text-center' : 'items-start px-3', className)}>
            {icon && <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground [&_svg]:size-5">{icon}</span>}
            <p className={cn('text-base font-medium text-foreground', icon && 'mt-4')}>{title}</p>
            {children && <div className="mt-1 max-w-sm text-base text-muted-foreground">{children}</div>}
            {action && <div className="mt-4">{action}</div>}
        </div>
    )
}

const spinnerSize = { xs: 'size-3', sm: 'size-3.5', md: 'size-4', lg: 'size-5', xl: 'size-6', '2xl': 'size-8' } as const

/** Without a size it takes its context's (a button's icon size). Silent unless given a `label`, then announced as a status. */
export function Spinner({ size, label, className }: { size?: keyof typeof spinnerSize; label?: string; className?: string }) {
    return (
        <Loader2
            data-slot="spinner"
            aria-hidden={label ? undefined : true}
            role={label ? 'status' : undefined}
            aria-label={label}
            className={cn('shrink-0 animate-spin', size && spinnerSize[size], className)}
        />
    )
}
