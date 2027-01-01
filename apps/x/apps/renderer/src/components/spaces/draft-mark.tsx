import { Pencil } from 'lucide-react'

/**
 * The mark for an unsent draft: a pencil, read as "draft". The rail's space
 * and DM rows (2026-12-24, plans/spaces-rail-draft-indicator.md) and the
 * Threads rows (2027-01-01, plans/threads-rail-draft-indicator.md) draw this
 * one mark, so "draft" looks the same wherever it is said.
 */
export function DraftMark() {
    return (
        <span className="flex shrink-0 items-center text-muted-foreground" title="Unsent draft">
            <Pencil aria-hidden="true" className="size-3" />
            <span className="sr-only">, draft</span>
        </span>
    )
}
