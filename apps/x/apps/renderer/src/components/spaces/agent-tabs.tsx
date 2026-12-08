import { Fragment, useEffect, useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Badge, Count } from '@/components/kit/badge'
import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { SectionTitle } from '@/components/kit/page'
import { cn } from '@/lib/utils'

// The agent page's layout (2026-10-27): a rail of vertical tabs down the left,
// one per job, and the chosen job's screen on the right. A screen mounts the
// first time it is chosen and stays mounted, hidden, after that: an open file
// or a running command survives a look at another tab, and nothing loads
// before someone asks for it. Since 2026-11-13 there is no Danger zone tab:
// each delete sits on the row it deletes and asks once more (ConfirmButton);
// deleting the agent is on its card's ⋯ menu (delete-agent-dialog.tsx).

export type AgentTab = {
    id: string
    label: string
    icon: ReactNode
    /** Shown beside the label: how many of the thing the screen lists. */
    count?: number | undefined
    content: ReactNode
}

const MOVES = new Set(['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'])

export function AgentTabs({ tabs, value, onChange }: { tabs: AgentTab[]; value: string; onChange: (id: string) => void }) {
    const prefix = useId()
    const active = tabs.find((t) => t.id === value) ?? tabs[0]!
    // Screens seen so far stay mounted; a tab that has gone (alerts turned off, the VM deleted) just stops rendering.
    const [visited, setVisited] = useState<string[]>([active.id])
    if (!visited.includes(active.id)) setVisited([...visited, active.id])

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (!MOVES.has(e.key)) return
        e.preventDefault()
        const i = tabs.findIndex((t) => t.id === active.id)
        const n = tabs.length
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (i + 1) % n : (i - 1 + n) % n
        const tab = tabs[next]!
        onChange(tab.id)
        document.getElementById(`${prefix}tab-${tab.id}`)?.focus()
    }

    return (
        <div className="grid min-w-0 gap-5 sm:grid-cols-[10.5rem_minmax(0,1fr)]">
            <div role="tablist" aria-label="Agent" aria-orientation="vertical" onKeyDown={onKeyDown} className="flex gap-0.5 overflow-x-auto sm:sticky sm:top-0 sm:flex-col sm:self-start">
                {tabs.map((t) => {
                    const selected = t.id === active.id
                    return (
                        <Fragment key={t.id}>
                            <RowButton
                                type="button"
                                role="tab"
                                id={`${prefix}tab-${t.id}`}
                                aria-selected={selected}
                                aria-controls={`${prefix}panel-${t.id}`}
                                tabIndex={selected ? 0 : -1}
                                onClick={() => onChange(t.id)}
                                selected={selected}
                                className={cn(
                                    'flex w-auto shrink-0 items-center gap-2 px-2.5 py-1.5 text-sm font-medium text-muted-foreground sm:w-full',
                                    selected && 'font-semibold text-foreground',
                                )}
                            >
                                <span className="shrink-0 [&>svg]:size-3.5">{t.icon}</span>
                                <span className="truncate">{t.label}</span>
                                {t.count !== undefined && (
                                    <Count value={t.count} variant={selected ? 'solid' : 'muted'} className="ml-auto" />
                                )}
                            </RowButton>
                        </Fragment>
                    )
                })}
            </div>
            {tabs
                .filter((t) => visited.includes(t.id))
                .map((t) => (
                    <section key={t.id} role="tabpanel" id={`${prefix}panel-${t.id}`} aria-labelledby={`${prefix}tab-${t.id}`} hidden={t.id !== active.id} className="flex min-w-0 flex-col gap-4">
                        {t.content}
                    </section>
                ))}
        </div>
    )
}

/** A screen's top: what it is, a line on how it works, and its one main action on the right. */
export function ScreenHeader({ title, note, action }: { title: string; note?: string | undefined; action?: ReactNode }) {
    return (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-56">
                <SectionTitle as="h3" size="sm">{title}</SectionTitle>
                {note && <p className="mt-0.5 max-w-[62ch] text-sm leading-snug text-muted-foreground">{note}</p>}
            </div>
            {action && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{action}</div>}
        </div>
    )
}

/** A screen of several sections (Overview, 2026-11-13): the same gap above and below each, a hairline between them. */
export function Sections({ children }: { children: ReactNode }) {
    return <div className="flex min-w-0 flex-col divide-y divide-border [&>*]:py-5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">{children}</div>
}

/** A small heading inside a screen, for a second group below the first. */
export function Subhead({ children }: { children: ReactNode }) {
    return <h4 className="text-sm font-semibold text-foreground">{children}</h4>
}

/** A form for adding something, set off from the list it adds to. */
export function FormCard({ title, onSubmit, children }: { title: string; onSubmit: () => void; children: ReactNode }) {
    return (
        <Card asChild variant="soft" size="sm" className="flex flex-col gap-2">
            <form
                aria-label={title}
                onSubmit={(e: FormEvent) => {
                    e.preventDefault()
                    onSubmit()
                }}
            >
                <Subhead>{title}</Subhead>
                {children}
            </form>
        </Card>
    )
}

/** A list of things with their actions at the end of each row. */
export function Rows({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
    return (
        <Card asChild size="none" className={cn('flex flex-col divide-y divide-border', className)}>
            <ul aria-label={label}>
                {children}
            </ul>
        </Card>
    )
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
    return <li className={cn('flex min-h-9 items-center gap-2.5 px-3 py-1.5 text-sm', className)}>{children}</li>
}

export function Empty({ children }: { children: ReactNode }) {
    return <p className="text-sm text-muted-foreground">{children}</p>
}

const TAG_VARIANT = { muted: 'outline', warn: 'warning', accent: 'info' } as const

export function Tag({ children, tone = 'muted', title }: { children: ReactNode; tone?: 'muted' | 'warn' | 'accent'; title?: string }) {
    return <Badge variant={TAG_VARIANT[tone]} title={title}>{children}</Badge>
}

/** A plain text action at the end of a row: Replace, Rename, Open. */
export function RowAction({ children, onClick, disabled, pressed, className }: { children: ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean; className?: string }) {
    return (
        <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={onClick}
            {...(pressed !== undefined ? { 'aria-pressed': pressed } : {})}
            className={className}
        >
            {children}
        </Button>
    )
}

/**
 * An action that asks once more: the first click arms it (the label changes),
 * the second runs it; left alone, it disarms after a few seconds.
 */
export function ConfirmButton({ label, confirmLabel, onConfirm, disabled, busy, look = 'outline', className }: {
    label: string
    confirmLabel: string
    onConfirm: () => void
    disabled?: boolean
    busy?: boolean
    /** `outline`: a button at a screen's size; `text`: the smaller one, in a row. */
    look?: 'outline' | 'text'
    className?: string
}) {
    const [armed, setArmed] = useState(false)
    useEffect(() => {
        if (!armed) return
        const timer = setTimeout(() => setArmed(false), 5_000)
        return () => clearTimeout(timer)
    }, [armed])
    const click = () => {
        if (armed) {
            setArmed(false)
            onConfirm()
        } else setArmed(true)
    }
    // Armed, it turns solid red: the second click is the one that acts
    // (2026-12-08, kit buttons: replaces the red outline and the armed wash).
    return (
        <Button type="button" size={look === 'text' ? 'xs' : 'sm'} variant={armed ? 'destructive' : 'destructive-ghost'} disabled={disabled || busy} onClick={click} className={className}>
            {armed ? confirmLabel : label}
        </Button>
    )
}
