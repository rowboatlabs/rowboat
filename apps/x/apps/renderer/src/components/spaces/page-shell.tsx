import type { ReactNode, Ref, UIEventHandler } from 'react'
import { cn } from '@/lib/utils'

// Spaces redesign (2026-10-21): Activity, Discussions and Files share the
// Agents page's shape — a large title with its count, one line on what the
// page is, then a filter row, at the app's 14px body size — instead of each
// drawing its own 13px header strip. Same column as the Agents page.

export function SpacesPage({ label, title, count, subtitle, actions, toolbar, className, children, scrollRef, onScroll }: {
    label: string
    title: string
    count?: number
    subtitle?: ReactNode
    /** Buttons at the title's right. */
    actions?: ReactNode
    /** The filter row under the title. */
    toolbar?: ReactNode
    className?: string
    children: ReactNode
    scrollRef?: Ref<HTMLElement>
    onScroll?: UIEventHandler<HTMLElement>
}) {
    return (
        <section ref={scrollRef} onScroll={onScroll} aria-label={label} className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background', className)}>
            <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-8 sm:py-10">
                <header className="flex flex-wrap items-end justify-between gap-4">
                    <div className="min-w-0">
                        <h1 className="flex items-baseline gap-2.5 text-3xl font-semibold tracking-tight">
                            {title}
                            {count !== undefined && <span className="text-lg font-normal tabular-nums text-muted-foreground">{count}</span>}
                        </h1>
                        {subtitle && <p className="mt-1 text-base text-ink-secondary">{subtitle}</p>}
                    </div>
                    {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
                </header>
                {toolbar && <div className="mt-6 flex flex-wrap items-center gap-3">{toolbar}</div>}
                <div className="mt-4">{children}</div>
            </div>
        </section>
    )
}

/** A quiet empty state, left-aligned with the page: an icon in a soft tile, one line of what to do. */
export function SpacesEmpty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
    return (
        <div className="flex flex-col items-start px-3 py-12">
            <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground [&_svg]:size-5">{icon}</span>
            <p className="mt-4 text-base font-medium">{title}</p>
            {children && <p className="mt-1 max-w-sm text-base text-muted-foreground">{children}</p>}
        </div>
    )
}
