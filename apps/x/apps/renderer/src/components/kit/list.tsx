import { createContext, useContext, type ComponentProps } from 'react'
import { cva } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import './reveal.css'

// Lists of rows (2026-12-10, "pages look the same" in rowboat, part 2): rows
// were rebuilt on every page, with about 30 padding recipes and a dozen hover
// and selected looks; some opened only from their title, some were a div with
// role="button" that no key reached, and three pages copied one table. A list
// is the kit's List, a row its ListRow; className carries layout only.
//
//   List            the rows' frame: `card` a bordered card with a rule between
//                   rows (a page's list of things, a table), `flush` the rules
//                   alone, edge to edge in a pane (a task's runs), `plain` rows
//                   that stand apart on the page (a feed of threads or activity)
//   ListHeader      a card list's column titles, on the rows' own grid
//   ListRow         one row: the hover (only on a row that opens something), the
//                   selected state, the keyboard focus ring; `size` sm a dense
//                   line in a popover or a panel, md a line (the default), lg
//                   two lines beside a tile or an avatar
//   ListRowTarget   the button that opens the row, stretched over all of it, so
//                   a click anywhere on the row opens it
//   ListRowActions  the row's other controls, above the target; `reveal` shows
//                   them the kit's Reveal way (kit/reveal): on hover, on keyboard
//                   focus in the row, while their menu is open, and always on a
//                   screen that cannot hover

const ListFrame = createContext<'card' | 'flush' | 'plain'>('card')

export function List({ variant = 'card', className, ...props }: ComponentProps<'ul'> & { variant?: 'card' | 'flush' | 'plain' }) {
    return (
        <ListFrame.Provider value={variant}>
            <ul data-slot="list" className={cn('flex min-w-0 flex-col',
                variant === 'card' ? 'divide-y divide-border overflow-hidden rounded-xl border border-border bg-card' : variant === 'flush' ? 'divide-y divide-border' : 'gap-0.5',
                className)} {...props} />
        </ListFrame.Provider>
    )
}

/**
 * Column titles over a card list's rows; give it the rows' grid. Hidden from a
 * screen reader, which reads each row, unless it is `sortable`: its titles are
 * then buttons that sort the list (2026-12-17, the Files list), and a control
 * must stay reachable.
 */
export function ListHeader({ sortable = false, className, ...props }: ComponentProps<'li'> & { sortable?: boolean }) {
    return <li aria-hidden={sortable ? undefined : 'true'} data-slot="list-header" className={cn('bg-muted/30 px-4 py-3 text-sm text-muted-foreground', className)} {...props} />
}

const row = cva(
    // The hover is the theme's; the ring is inset so a card's rounded edge never clips it.
    'group/row relative flex min-w-0 items-center gap-3 text-left text-base transition-colors has-[[data-slot=list-row-target]]:hover:bg-accent '
    + 'has-[[data-slot=list-row-target]:focus-visible]:ring-2 has-[[data-slot=list-row-target]:focus-visible]:ring-inset has-[[data-slot=list-row-target]:focus-visible]:ring-ring '
    // A row whose menu or popover is open stays lit while it is: a trigger with a popup, not a
    // folder opened in a tree (2026-12-21, the Files list), which says aria-expanded too.
    + 'data-[state=open]:bg-accent has-[[aria-haspopup][aria-expanded=true]]:bg-accent '
    // A link in the row's text (a task's result) stays a link, above the target.
    + '[&_a]:relative [&_a]:z-10',
    {
        variants: {
            frame: { card: 'px-4', flush: 'px-4', plain: 'rounded-md px-3' },
            size: { sm: 'py-1.5', md: 'py-2.5', lg: 'py-3' },
        },
        compoundVariants: [{ frame: 'plain', size: 'sm', class: 'px-2' }],
    },
)

export function ListRow({ size = 'md', selected = false, className, ...props }: ComponentProps<'li'> & { size?: 'sm' | 'md' | 'lg'; selected?: boolean }) {
    const frame = useContext(ListFrame)
    return (
        <li data-slot="list-row" data-reveal-host="" data-selected={selected || undefined}
            className={cn(row({ frame, size }), selected && 'bg-selected hover:bg-selected', className)} {...props} />
    )
}

/** The row's button: what it opens. Its after: covers the row, so the whole row is the click target. */
export function ListRowTarget({ className, type, ...props }: ComponentProps<'button'>) {
    return (
        <button data-slot="list-row-target" type={type ?? 'button'}
            className={cn("min-w-0 text-left outline-none after:absolute after:inset-0 after:content-['']", className)} {...props} />
    )
}

export function ListRowActions({ reveal = false, className, ...props }: ComponentProps<'div'> & { reveal?: boolean }) {
    return (
        <div data-slot="list-row-actions" {...(reveal ? { 'data-reveal': '' } : {})}
            className={cn('relative z-10 flex shrink-0 items-center gap-1', className)} {...props} />
    )
}
