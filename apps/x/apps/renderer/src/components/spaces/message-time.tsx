import type { ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { formatFullTimestamp } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'

/**
 * A message's time with its full date in the kit tooltip (2026-12-22,
 * plans/timestamp-accessible-tooltips.md). The native `title` it replaces
 * showed after about a second, never on keyboard focus, and in OS chrome;
 * screen readers mostly skipped it. Now it is a `<time>` whose accessible
 * text is the full date, and the row's main time is a tab stop that opens the
 * tooltip on focus (Escape closes it).
 */
export function MessageTime({ at, focusable = false, prefix, className, children }: {
    /** ISO time. */
    at: string
    /** The row's main time: a tab stop. Secondary times ("(edited)", "Last reply") stay hover-only. */
    focusable?: boolean
    /** Read before the full date, e.g. "Edited". */
    prefix?: string
    className?: string
    children: ReactNode
}) {
    const full = formatFullTimestamp(at)
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <time dateTime={at} tabIndex={focusable ? 0 : undefined} className={cn(focusable && 'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}>
                    <span aria-hidden="true">{children}</span>
                    <span className="sr-only">{prefix ? `${prefix} ${full}` : full}</span>
                </time>
            </TooltipTrigger>
            <TooltipContent>{prefix ? `${prefix} ${full}` : full}</TooltipContent>
        </Tooltip>
    )
}
