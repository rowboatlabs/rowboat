import type { ReactNode } from 'react'
import { Card } from '@/components/kit/card'
import { SectionTitle } from '@/components/kit/page'
import { cn } from '@/lib/utils'

// Settings, laid out one way (2026-12-12, "controls" in rowboat): each settings
// tab drew its own sections (an <h4> at medium or semibold weight, a line under
// it at its own margin, an icon before some) and its own rows (a card with a
// switch at the right, centred on one tab and top-aligned on another).
//
//   SettingsSection  a titled group: its title (an h4), a line on what it does,
//                    an icon or a badge beside the title, then its rows or controls
//   SettingsRow      one setting on a card: its name, a line on what it does,
//                    and its control (a switch, a button, a select) at the right

export function SettingsSection({ title, description, icon, badge, action, className, children }: {
    title: ReactNode
    description?: ReactNode
    /** A small icon before the title (Plan, Log out). */
    icon?: ReactNode
    /** Beside the title: Unavailable, Beta. */
    badge?: ReactNode
    /** At the right of the title: the section's one action. */
    action?: ReactNode
    className?: string
    children?: ReactNode
}) {
    return (
        <section data-slot="settings-section" className={cn('flex min-w-0 flex-col gap-3', className)}>
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
                        {icon}
                        <SectionTitle as="h4" size="sm">{title}</SectionTitle>
                        {badge}
                    </div>
                    {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
                </div>
                {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
            </div>
            {children}
        </section>
    )
}

export function SettingsRow({ label, description, control, className, children }: {
    label: ReactNode
    description?: ReactNode
    /** The setting's control, at the right: a Switch, a Button, a select. */
    control?: ReactNode
    className?: string
    /** Under the row's text, inside its card: a field the setting opens. */
    children?: ReactNode
}) {
    return (
        <Card size="sm" data-slot="settings-row" className={cn('flex flex-col gap-3', className)}>
            <div className="flex items-center gap-4">
                <div className="min-w-0 flex-1">
                    <div className="text-base font-medium">{label}</div>
                    {description && <div className="mt-0.5 text-sm text-muted-foreground">{description}</div>}
                </div>
                {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
            </div>
            {children}
        </Card>
    )
}
