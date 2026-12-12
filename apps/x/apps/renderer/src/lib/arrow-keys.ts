import type { KeyboardEvent } from 'react'

// Arrow keys in a panel of rows (2026-12-12, "controls" in rowboat): the People
// panel is a roster whose rows open profile cards, not a menu of commands, so it
// stays a panel, and Up, Down, Home and End move between its rows as a menu's
// would. A row is any element marked data-row.

const KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])

export function moveBetweenRows(event: KeyboardEvent<HTMLElement>): void {
    if (!KEYS.has(event.key) || event.defaultPrevented) return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-row]'))
        .filter((row) => !row.matches(':disabled') && !row.closest('[hidden]'))
    if (rows.length === 0) return
    event.preventDefault()
    const at = rows.findIndex((row) => row === target || row.contains(target))
    const next = event.key === 'Home' ? 0
        : event.key === 'End' ? rows.length - 1
            : at < 0 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1)
                : Math.min(rows.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))
    rows[next]!.focus()
}
