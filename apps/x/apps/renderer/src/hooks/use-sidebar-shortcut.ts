import { useShortcut } from '@/hooks/use-shortcut'

/** ⌘B / Ctrl+B toggles the open view's sidebar, in Spaces and Local alike
 *  (2026-11-13). A rich-text editor keeps ⌘B for bold. */
export function useSidebarShortcut(enabled: boolean, toggle: () => void) {
    useShortcut('toggleSidebar', () => toggle(), { enabled, notInRichText: true })
}
