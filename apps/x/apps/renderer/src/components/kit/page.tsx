import type { ComponentProps, ReactNode, Ref, UIEventHandler } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { AlertCircle, Loader2 } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// How a page is put together (2026-12-08, "standardised components" in
// rowboat): the same header on every page, the same few heading sizes, the
// same empty state and the same spinner. The page header is the Spaces pages'
// (SpacesPage, 2026-10-21, which Agents, Activity and Files shared); Page is
// that page, now every page's (2026-12-10).
// className carries layout only; kit.test.ts enforces it.
//
//   Page          a whole page: the header in the page's column, a filter row, the
//                 body (2026-12-10); PageColumn lines a row up with that column.
//                 `tabs` is a row of the kit's Tabs between the two, for a page
//                 that is several (2026-12-19: Activity's Messages, Calendar, Tasks)
//   PageHeader    a page's title (text-3xl), its count, one line on what the page
//                 is, and the buttons at its right; only Page draws it
//   PaneHeader    the bar at the top of a pane, at one of two heights
//   PaneFooter    the quiet bar at the foot of a page or a pane: its keys and a count
//                 (2026-12-21, the Files redesign); Page draws it from `footer`
//   SectionTitle  a heading inside a page: lg (text-2xl) a detail pane's title, md (text-lg) a section, sm (text-base) a
//                 group in a card or a dialog, label (text-xs, muted) a small label;
//                 tone muted or destructive for its state
//   EmptyState    what a page or a list shows with nothing in it: an icon in a soft
//                 tile, one line, an optional line under it and an action
//   LoadingState  what a page or a pane shows while its content loads: the spinner
//                 and one line, "Loading…" unless it says what (2026-12-10)
//   ErrorState    what it shows when its content could not load: what failed, why,
//                 and Try again (2026-12-10)
//   Spinner       work in progress, sized like the icon it stands in for
//
// The three states share a place (2026-12-10, "pages look the same" in rowboat,
// part 3): `start` at the page's own edge, under its title (a page's body, a
// list's); `center` in the middle of a pane (a viewer, a panel, a board column).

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

// The page's column (2026-12-10, "pages look the same" in rowboat): every page
// had its own (1120px at 30px, 720px, max-w-4xl, max-w-5xl, the pane's edge),
// so the title moved as you switched pages, even between one space's tabs.
// `list` is the column the Spaces pages set; `narrow` a page you read or fill
// in (the to-do list, a space's settings).
const pageColumn = cva('mx-auto w-full px-4 sm:px-8', {
    variants: { width: { list: 'max-w-5xl', narrow: 'max-w-3xl' } },
    defaultVariants: { width: 'list' },
})

/** A row inside a `bleed` body that lines up with the page's column (a canvas's own bar). */
export function PageColumn({ width, className, ...props }: ComponentProps<'div'> & VariantProps<typeof pageColumn>) {
    return <div data-slot="page-column" className={cn(pageColumn({ width }), className)} {...props} />
}

/**
 * A whole page: its header in the column, a filter row under it, then the body.
 * The header stays put; the body scrolls (`scroll`), fills the rest of the pane
 * in the column (`fill`: a board, a calendar, which scroll themselves), or fills
 * it edge to edge (`bleed`: a canvas, a graph).
 */
export function Page({ label, title, count, description, actions, tabs, toolbar, footer, width, body = 'scroll', scrollRef, onScroll, className, children, ...props }: Omit<ComponentProps<'section'>, 'title' | 'onScroll'> & {
    /** The page's name for a screen reader; the title, when that is text. */
    label?: string
    title: ReactNode
    count?: number
    description?: ReactNode
    /** Buttons at the title's right. */
    actions?: ReactNode
    /** The page's own tabs, under the title and above the filter row. */
    tabs?: ReactNode
    /** The filter row under the title. */
    toolbar?: ReactNode
    /** A bar under the body, in the page's column: the page's keys (2026-12-21). */
    footer?: ReactNode
    width?: 'list' | 'narrow'
    body?: 'scroll' | 'fill' | 'bleed'
    /** The scrolling body's (`scroll` only): a list that loads more as it nears the end. */
    scrollRef?: Ref<HTMLDivElement>
    onScroll?: UIEventHandler<HTMLDivElement>
    className?: string
    children?: ReactNode
}) {
    return (
        <section data-slot="page" aria-label={label ?? (typeof title === 'string' ? title : undefined)} {...props}
            className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background', className)}>
            <div className={cn(pageColumn({ width }), 'shrink-0 pt-8 sm:pt-10')}>
                <PageHeader title={title} count={count} description={description} actions={actions} />
                {tabs && <div className="mt-4">{tabs}</div>}
                {toolbar && <div className={cn('flex flex-wrap items-center gap-3', tabs ? 'mt-4' : 'mt-6')}>{toolbar}</div>}
            </div>
            {body === 'scroll' ? (
                <div ref={scrollRef} onScroll={onScroll} data-slot="page-body" className="mt-4 min-h-0 flex-1 overflow-y-auto">
                    <div className={cn(pageColumn({ width }), 'flex min-h-full flex-col pb-10')}>{children}</div>
                </div>
            ) : (
                <div data-slot="page-body" className={cn('mt-4 flex min-h-0 flex-1 flex-col', body === 'fill' && cn(pageColumn({ width }), 'pb-6'))}>{children}</div>
            )}
            {footer && <PaneFooter><div className={cn(pageColumn({ width }), 'flex items-center gap-5')}>{footer}</div></PaneFooter>}
        </section>
    )
}

// One bar at the top of a pane (2026-12-10): the bars measured 42, 47, 56 and
// 59px. `pane` is the bar under the titlebar (a space's header, a rail's, a
// viewer's), at --rowboat-header; `split` a pane's own bar beside another under
// it (the stream's and a thread's, a task's), at --rowboat-subheader.
const paneHeader = cva('flex shrink-0 items-center border-b border-border px-4', {
    variants: { size: { pane: 'min-h-(--rowboat-header)', split: 'min-h-(--rowboat-subheader)' } },
    defaultVariants: { size: 'pane' },
})

/** A `div` unless `as="header"`: a header outside a section is the page's banner landmark. */
export function PaneHeader({ as: Tag = 'div', size, className, ...props }: ComponentProps<'div'> & VariantProps<typeof paneHeader> & { as?: 'div' | 'header' }) {
    return <Tag data-slot="pane-header" className={cn(paneHeader({ size }), className)} {...props} />
}

/**
 * The quiet bar at the foot of a page or a pane (2026-12-21, the Files redesign): the keys that
 * work here and a count, in small muted type. A keyboard's affordance, so a touch screen and a
 * narrow window go without it.
 */
export function PaneFooter({ className, ...props }: ComponentProps<'div'>) {
    return <div data-slot="pane-footer" className={cn('flex h-10 shrink-0 items-center gap-5 border-t border-border px-4 text-xs text-muted-foreground max-md:hidden pointer-coarse:hidden', className)} {...props} />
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

const state = cva('flex flex-col', {
    variants: {
        align: {
            // At the column's edge, as the title is: it sat 12px in (2026-12-10).
            start: 'items-start',
            center: 'items-center px-6 text-center',
        },
        size: { md: 'py-12', sm: 'py-4' },
    },
    defaultVariants: { align: 'start', size: 'md' },
})
type StateProps = VariantProps<typeof state> & { className?: string }
// The icon's tile: 44px on a page, 32px in a panel.
const TILE = 'flex size-11 items-center justify-center rounded-xl [&_svg]:size-5 group-data-[size=sm]/state:size-8 group-data-[size=sm]/state:rounded-lg group-data-[size=sm]/state:[&_svg]:size-4'

export function EmptyState({ icon, title, children, action, align, size, className }: StateProps & {
    icon?: ReactNode
    title: ReactNode
    /** One more line: what to do. */
    children?: ReactNode
    action?: ReactNode
}) {
    return (
        <div data-slot="empty-state" data-size={size ?? 'md'} className={cn('group/state', state({ align, size }), className)}>
            {icon && <span className={cn(TILE, 'bg-muted text-muted-foreground')}>{icon}</span>}
            <p className={cn('font-medium text-foreground', size === 'sm' ? 'text-sm' : 'text-base', icon && (size === 'sm' ? 'mt-2' : 'mt-4'))}>{title}</p>
            {children && <div className={cn('mt-1 max-w-sm text-muted-foreground', size === 'sm' ? 'text-sm' : 'text-base')}>{children}</div>}
            {action && <div className="mt-4">{action}</div>}
        </div>
    )
}

/** While a page's or a pane's content loads: the spinner and what is loading, announced once. */
export function LoadingState({ label, align, size, className }: StateProps & { label?: ReactNode }) {
    const { t } = useI18n()
    const resolvedLabel = label ?? t('common.loading')
    return (
        <div data-slot="loading-state" role="status" className={cn(state({ align, size }), className)}>
            <span className={cn('flex items-center gap-2 text-muted-foreground', size === 'sm' ? 'text-sm' : 'text-base')}>
                <Spinner size={size === 'sm' ? 'sm' : 'md'} />{resolvedLabel}
            </span>
        </div>
    )
}

// A page that keeps its own words for a failure ("Could not load live notes.") gives them
// as the detail too; said twice, they are said once.
const said = (text: string) => text.trim().replace(/[.!]+$/, '').toLowerCase()
const repeats = (title: ReactNode, detail: ReactNode) => typeof title === 'string' && typeof detail === 'string' && said(title) === said(detail)

/** When a page's or a pane's content could not load: what failed, why, and a way to try again. */
export function ErrorState({ title, children, onRetry, retryLabel, action, align, size, className }: StateProps & {
    /** What could not load: "Could not load the graph". */
    title: ReactNode
    /** Why, when it is known: the error's own words. */
    children?: ReactNode
    onRetry?: () => void
    retryLabel?: string
    /** A way on that is not trying again: back to the list. */
    action?: ReactNode
}) {
    const { t } = useI18n()
    const resolvedRetryLabel = retryLabel ?? t('common.tryAgain')
    return (
        <div data-slot="error-state" role="alert" data-size={size ?? 'md'} className={cn('group/state', state({ align, size }), className)}>
            <span className={cn(TILE, 'bg-destructive/10 text-destructive')}><AlertCircle /></span>
            <p className={cn('font-medium text-foreground', size === 'sm' ? 'mt-2 text-sm' : 'mt-4 text-base')}>{title}</p>
            {children && !repeats(title, children) && <div className={cn('mt-1 max-w-sm text-muted-foreground [overflow-wrap:anywhere]', size === 'sm' ? 'text-sm' : 'text-base')}>{children}</div>}
            {(onRetry || action) && <div className="mt-4 flex flex-wrap items-center gap-2">
                {onRetry && <Button variant="outline" size="sm" onClick={onRetry}>{resolvedRetryLabel}</Button>}
                {action}
            </div>}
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
