import type { ReactNode } from 'react'
import { AlertCircle, Square } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { ListRowActions, ListRowTarget } from '@/components/kit/list'
import { Spinner } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'

// The rows Background tasks and Live notes share (2026-12-10, "pages look the
// same"): each lists agents that run on their own, with a name, what it does,
// when it last ran and whether it runs, and the two had copied the cells (and
// drifted: "Updating" and "Updating…", a Stop button of two sizes). When one
// last ran is formatLastRanLabel, in lib/relative-time.

/** The row's first cell: the name is the row's target; under it, which one, what it does, and why its last run failed. */
export function AgentRowName({ name, onOpen, detail, preview, error }: {
    name: string
    onOpen: () => void
    /** Which one it is: a slug, a path. */
    detail: ReactNode
    /** The first line of what it does. */
    preview?: string
    /** The last run's error, when it failed. */
    error?: string
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                {error && <AlertCircle className="size-3.5 shrink-0 text-warning" aria-label="Last run failed" />}
                <ListRowTarget onClick={onOpen} className="truncate">{name}</ListRowTarget>
            </span>
            <span className="truncate text-sm text-muted-foreground">{detail}</span>
            {preview && <span className="truncate text-sm text-muted-foreground">{preview}</span>}
            {error && <span className="truncate text-sm text-warning">{error}</span>}
        </div>
    )
}

/** The row's state cell: while it runs, that it is and a way to stop it; otherwise its switch. */
export function AgentRowState({ label, running, stopping, updating, active, onStop, onToggle }: {
    /** What the switch is for, said with the row's name. */
    label: string
    running: boolean
    stopping: boolean
    updating: boolean
    active: boolean
    onStop: () => void
    onToggle: (active: boolean) => void
}) {
    if (running) {
        return (
            <ListRowActions className="flex-wrap gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-selected px-2 py-0.5 text-sm font-medium text-foreground animate-pulse">
                    <Spinner size="xs" />
                    Updating…
                </span>
                <Button variant="destructive" size="xs" onClick={onStop} disabled={stopping}>
                    {stopping ? <Spinner size="xs" /> : <Square className="size-3" />}
                    Stop
                </Button>
            </ListRowActions>
        )
    }
    return (
        <ListRowActions className="gap-3">
            <Switch aria-label={label} checked={active} onCheckedChange={onToggle} disabled={updating} />
            <span className="min-w-16 text-sm font-medium text-foreground">{active ? 'Active' : 'Inactive'}</span>
            {updating && <Spinner size="md" className="text-muted-foreground" />}
        </ListRowActions>
    )
}
