import { keyLabel, type ShortcutKeys } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'

/**
 * A shortcut as one small chip per key (⌘ · N). `tone="dark"` sits on a tooltip.
 * The app's one keycap (2026-12-12, "controls" in rowboat): the command palette,
 * the search panel, the email shortcuts and a to-do's N hint each drew their own.
 */
/**
 * What the keys do here, in a row (2026-12-21, the Files redesign's footer): each hint is its keys,
 * then a word. `Up`, `Down`, `Left`, `Right` and `Enter` draw as arrows and ↵.
 */
export function KeyHints({ hints }: { hints: { keys: ShortcutKeys; label: string }[] }) {
    return (
        <span className="flex min-w-0 items-center gap-5">
            {hints.map((h) => (
                <span key={h.label} className="flex shrink-0 items-center gap-1.5">
                    <Keys keys={h.keys} />
                    {h.label}
                </span>
            ))}
        </span>
    )
}

export function Keys({ keys, tone = 'plain', className }: {
    keys: ShortcutKeys
    tone?: 'plain' | 'dark'
    className?: string
}) {
    return (
        <span data-slot="keys" className={cn('inline-flex shrink-0 items-center gap-[3px]', className)} aria-hidden="true">
            {keys.map((key) => (
                // Exception (kit/badge): the app's one keycap, a key's chip rather than a badge or a count.
                <kbd key={key} className={cn(
                    'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs px-1 font-sans text-xs leading-none font-medium',
                    tone === 'dark' ? 'bg-[color-mix(in_srgb,currentColor_16%,transparent)] text-inherit' : 'bg-selected text-muted-foreground',
                )}>{keyLabel(key)}</kbd>
            ))}
        </span>
    )
}
