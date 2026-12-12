import { useEffect, useLayoutEffect, useRef } from 'react'
import { isRichTextTarget, isShortcut, type ShortcutId } from '@/lib/shortcuts'

/**
 * Bind one of the app's shortcuts (lib/shortcuts.ts) on the whole window
 * (2026-12-12, "controls" in rowboat): one matcher, so ⌘ on a Mac and Ctrl
 * elsewhere, Shift and Alt are read the same way everywhere, and one rule for
 * when it stands back: a key someone already handled (defaultPrevented), and,
 * with `notInRichText`, a key a rich-text editor owns (⌘B for bold).
 * The handler returns false to leave the key alone (not handled, not prevented).
 */
export function useShortcut(id: ShortcutId, handler: (event: KeyboardEvent) => void | false, { enabled = true, notInRichText = false }: {
    enabled?: boolean
    notInRichText?: boolean
} = {}) {
    const handlerRef = useRef(handler)
    useLayoutEffect(() => { handlerRef.current = handler })
    useEffect(() => {
        if (!enabled) return
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || !isShortcut(event, id)) return
            if (notInRichText && isRichTextTarget(event.target)) return
            if (handlerRef.current(event) === false) return
            event.preventDefault()
        }
        // On the window: a key bubbles there from wherever focus is, after every handler on the way.
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [id, enabled, notInRichText])
}
