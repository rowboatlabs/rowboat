import { useState, type ReactNode } from 'react'
import { RowButton } from '@/components/kit/button'
import { PageColumn, SectionTitle } from '@/components/kit/page'

// What the Graph tab's two maps share (2026-12-09): the bar over each, and a
// card's lists. A picked topic's card (space-graph-view.tsx) and a picked
// member's (space-team-view.tsx) are both short headed lists.

/** Rows a card's list shows before "Show all". */
const CARD_ROWS = 5

function CardHeading({ children }: { children: ReactNode }) {
    return <SectionTitle as="h3" size="label" className="mb-1 mt-4">{children}</SectionTitle>
}

/** A card's list: the first few, and the rest behind "Show all". Nothing at all when the list is empty. */
export function CardRows<T>({ title, items, row }: { title: string; items: readonly T[]; row: (item: T) => ReactNode }) {
    const [all, setAll] = useState(false)
    if (items.length === 0) return null
    return <><CardHeading>{title}</CardHeading>
        {(all ? items : items.slice(0, CARD_ROWS)).map(row)}
        {!all && items.length > CARD_ROWS && <RowButton onClick={() => setAll(true)} className={`${CARD_ROW} text-muted-foreground`}>Show all {items.length}</RowButton>}</>
}

/** A row that reaches the card's edges, so its hover fill is not inset from the text it lines up with. */
export const CARD_ROW = '-mx-1.5 w-[calc(100%+12px)] px-1.5 py-1'

/** The row over either map: the switch between them, then what that map has to say or set. */
/** The graph's own bar, in the page's column over the edge-to-edge graph (2026-12-10). */
export function GraphBar({ switcher, children }: { switcher: ReactNode; children?: ReactNode }) {
    return <PageColumn className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2">{switcher}{children}</PageColumn>
}
