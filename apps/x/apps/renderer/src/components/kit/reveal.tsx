import type { ComponentProps } from 'react'
import { Slot } from 'radix-ui'
import './reveal.css'

// Row actions for keyboard and touch (2026-12-11, "behaviour" in rowboat, part 3):
// about 50 controls (close a tab, a row's ⋯ menu, remove an attachment, delete a
// block) appeared only under a mouse. Under a keyboard some never showed, or were
// `hidden` and so out of Tab's reach; on a touch screen none showed at all.
//
//   Reveal       a control shown on hover; `asChild` puts the behaviour on the
//                child itself (a menu's trigger, an IconButton) rather than a
//                wrapper. `shown` keeps it showing while it carries state (a
//                copied tick, a collapsed section's chevron).
//   data-reveal-host
//                on the element whose hover shows it: the row, the card, the
//                tab. A ListRow is one already.
//
// The rule itself is CSS (reveal.css): shown when its host is hovered or holds
// keyboard focus, while its menu is open, and always on a screen that cannot
// hover.

export function Reveal({ asChild = false, shown = false, ...props }: ComponentProps<'div'> & { asChild?: boolean; shown?: boolean }) {
    const Comp = asChild ? Slot.Root : 'div'
    return <Comp data-reveal={shown ? 'shown' : ''} {...props} />
}
