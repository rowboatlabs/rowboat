import { useEffect, useMemo, useState } from 'react'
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
    useEffect(() => {
        if (!active) return
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || !opensShortcutSheet(e, isMac)) return
            e.preventDefault()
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
        />
    )
}
