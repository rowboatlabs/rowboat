import { useEffect, useMemo, useRef, useState } from 'react'
import { ShortcutSheetDialog } from '@/components/email-shortcuts-dialog'
import { isMac } from '@/lib/shortcuts'
import { opensShortcutSheet, SPACES_SHORTCUT_CATEGORIES, spacesShortcuts } from '@/lib/spaces-shortcuts'

/**
 * The Spaces keyboard shortcuts sheet (2026-12-26, plans/keyboard-shortcuts-modal.md):
 * `?` outside a text field, or ⌘/ (Ctrl+/) anywhere, while Spaces is the open
 * view. The kit Dialog under ShortcutSheetDialog traps the focus, closes on
 * Escape or outside click, and hands the focus back on close.
 */
export function SpacesShortcutsSheet({ active }: { active: boolean }) {
    const [open, setOpen] = useState(false)
    const shortcuts = useMemo(() => spacesShortcuts(isMac), [])
    // Opened by a key, the sheet has no trigger to hand the focus back to, so
    // it keeps what had it (a message, the composer) and returns it on close.
    const returnTo = useRef<HTMLElement | null>(null)
    useEffect(() => {
        if (!active) return
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || !opensShortcutSheet(e, isMac)) return
            e.preventDefault()
            if (!document.activeElement?.closest('[role="dialog"]')) returnTo.current = document.activeElement as HTMLElement | null
            // ⌘/ toggles; ? only opens (inside the sheet it types into the filter).
            setOpen((o) => (e.key === '/' ? !o : true))
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [active])
    return (
        <ShortcutSheetDialog
            open={open}
            onOpenChange={setOpen}
            shortcuts={shortcuts}
            categories={SPACES_SHORTCUT_CATEGORIES}
            placeholder="Filter by action or key (bold, esc, ⌘K)…"
            // ⌘K is search here, not a palette of these (2026-12-26).
            paletteRuns={false}
            onCloseAutoFocus={(event) => {
                const target = returnTo.current
                returnTo.current = null
                if (!target?.isConnected) return
                event.preventDefault()
                target.focus({ preventScroll: true })
            }}
        />
    )
}
