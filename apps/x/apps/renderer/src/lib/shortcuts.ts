import { shortcuts } from '@x/shared'

// The app's keyboard shortcuts, for binding and showing them. The chords live in
// @x/shared's shortcuts registry (2026-12-12, "controls" in rowboat), which the
// desktop's menu bar reads too, so the menu, a tooltip's keys and the key that
// works are one list. Bind one with useShortcut (hooks/use-shortcut.ts).

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
/** The one platform check for keys (2026-12-12): five files kept their own. */
export const isMac = IS_MAC

/** A chord's label as text, for a chord that is not an app shortcut (a composer's ⌘⇧K):
 *  `chord('K', { shift: true })` → "⌘⇧K" on a Mac, "Ctrl+Shift+K" elsewhere. */
export function chord(key: string, mods: { shift?: boolean; alt?: boolean } = {}): string {
    if (IS_MAC) return `⌘${mods.alt ? '⌥' : ''}${mods.shift ? '⇧' : ''}${key}`
    return `Ctrl+${mods.alt ? 'Alt+' : ''}${mods.shift ? 'Shift+' : ''}${key}`
}

/** "mod" is ⌘ on macOS and Ctrl elsewhere. */
export type ShortcutKeys = readonly string[]
export type ShortcutId = shortcuts.ShortcutId

/** Every shortcut's chord on this platform, as Keys shows it. */
export const SHORTCUTS = Object.fromEntries(
    (Object.keys(shortcuts.SHORTCUTS) as ShortcutId[]).map((id) => [id, shortcuts.chordFor(id, IS_MAC)]),
) as Record<ShortcutId, ShortcutKeys>

export function keyLabel(key: string): string {
    if (key === 'mod') return IS_MAC ? '⌘' : 'Ctrl'
    if (key === 'shift') return IS_MAC ? '⇧' : 'Shift'
    if (key === 'alt') return IS_MAC ? '⌥' : 'Alt'
    if (key === 'Left') return '←'
    if (key === 'Right') return '→'
    if (key === 'Up') return '↑'
    if (key === 'Down') return '↓'
    if (key === 'Plus') return '+'
    if (key === 'Enter') return IS_MAC ? '↵' : 'Enter'
    return key
}

/** A shortcut as text, where a row has no room for Keys: "⌘2" on a Mac, "Ctrl+2" elsewhere. */
export function shortcutLabel(id: ShortcutId): string {
    return SHORTCUTS[id].map(keyLabel).join(IS_MAC ? '' : '+')
}

/** Whether a keydown is this shortcut, on this platform. */
export function isShortcut(event: KeyboardEvent, id: ShortcutId): boolean {
    return shortcuts.matchesChord(event, shortcuts.chordFor(id, IS_MAC))
}

/** A rich-text editor (notes, email compose), where ⌘B means bold. Plain
 *  inputs and textareas — the chat box — have no bold, so ⌘B still works there. */
export function isRichTextTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    return Boolean(el?.isContentEditable)
}
