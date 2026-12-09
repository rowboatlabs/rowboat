import type { ReactNode, Ref, UIEventHandler } from 'react'
import { cn } from '@/lib/utils'
import { EmptyState, PageHeader } from '@/components/kit/page'

// Spaces redesign (2026-10-21): Activity, Discussions and Files share the
// Agents page's shape — a large title with its count, one line on what the
// page is, then a filter row — instead of each drawing its own header strip.
// Same column as the Agents page. The header and the empty state are the
// kit's PageHeader and EmptyState (2026-12-08), which every page now uses.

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
                <PageHeader title={title} count={count} description={subtitle} actions={actions} />
                {toolbar && <div className="mt-6 flex flex-wrap items-center gap-3">{toolbar}</div>}
                <div className="mt-4">{children}</div>
            </div>
        </section>
    )
}

/** A quiet empty state, left-aligned with the page: an icon in a soft tile, one line of what to do. */
export function SpacesEmpty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
    return <EmptyState icon={icon} title={title}>{children}</EmptyState>
}
