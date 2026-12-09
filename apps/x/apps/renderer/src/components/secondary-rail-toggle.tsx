import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Keys } from '@/components/keys'
import { IconButton } from '@/components/kit/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import type { ShortcutKeys } from '@/lib/shortcuts'

/** The same collapse/lock control for every secondary rail, independent of the main sidebar; the same glyphs and size as the header's "Show sidebar" (2026-11-09).
 *  A rail with a keyboard toggle passes its `shortcut`, shown on hover (Spaces' ⌘B, 2026-11-13). */
export function SecondaryRailToggle({ open, onToggle, shortcut }: { open: boolean; onToggle: () => void; shortcut?: ShortcutKeys }) {
    const label = open ? 'Close sidebar' : 'Lock sidebar open'
    const button = <IconButton
        type="button"
        onClick={onToggle}
        tooltip={shortcut ? undefined : label}
        label={label}
    >
        {open ? <PanelLeftClose /> : <PanelLeftOpen />}
    </IconButton>
    if (!shortcut) return button
    return <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6} className="flex items-center gap-2">{label} <Keys keys={shortcut} tone="dark" /></TooltipContent>
    </Tooltip>
}
