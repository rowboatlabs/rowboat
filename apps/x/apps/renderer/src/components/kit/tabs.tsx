import { createContext, useContext, type ComponentProps, type ReactNode } from 'react'
import { Tabs as TabsPrimitive } from 'radix-ui'
import { Count } from '@/components/kit/badge'
import { cn } from '@/lib/utils'

// One set of tabs (2026-12-12, "controls" in rowboat): tabs were drawn five ways
// (space settings' underline with a hand-made count, the member directory's
// buttons, agent setup's vertical rows with their own arrow keys, a code
// thread's sessions as selected rows, and a raw Radix list). These are Radix's
// tabs, so the arrow keys, Home and End, and a screen reader's "tab, 2 of 4"
// come with them.
//
//   Tabs          the root: `value` and `onValueChange`, or `defaultValue`
//   TabsList      `underline` a row with a rule under it, the chosen tab
//                 underlined (a page's or a panel's sections); `vertical` a
//                 column of rows beside the content, the chosen one filled (an
//                 agent's settings). `size` sm for a popover or a pane's bar;
//                 `onBar` for tabs in a PaneHeader, whose rule they sit on.
//   TabsTrigger   a tab: its label, an `icon`, and a `count` beside it
//   TabsContent   what a tab shows. `keepMounted` keeps a tab's content once
//                 seen, for forms that must not lose what was typed; pass
//                 `hidden` while another tab shows, so it is hidden from a
//                 screen reader too (Radix leaves a kept panel unhidden).
//
// A choice among a few views of one thing (Columns | List) is the kit's
// Segmented, not tabs.

type Variant = 'underline' | 'vertical'
type Size = 'sm' | 'md'
const ListStyle = createContext<{ variant: Variant; size: Size }>({ variant: 'underline', size: 'md' })

export function Tabs({ className, ...props }: ComponentProps<typeof TabsPrimitive.Root>) {
    return <TabsPrimitive.Root data-slot="tabs" className={cn('min-w-0', className)} {...props} />
}

const LIST: Record<Variant, Record<Size, string>> = {
    underline: {
        md: 'flex w-full min-w-0 gap-6 overflow-x-auto overflow-y-hidden border-b border-border',
        sm: 'flex w-full min-w-0 gap-4 overflow-x-auto overflow-y-hidden border-b border-border px-2',
    },
    vertical: {
        md: 'flex min-w-0 gap-0.5 overflow-x-auto sm:flex-col',
        sm: 'flex min-w-0 gap-0.5 overflow-x-auto sm:flex-col',
    },
}

const TRIGGER: Record<Variant, Record<Size, string>> = {
    underline: {
        md: 'gap-2 border-b-2 border-transparent py-3 text-base data-[state=active]:border-primary',
        sm: 'gap-1.5 border-b-2 border-transparent py-2 text-sm data-[state=active]:border-primary',
    },
    vertical: {
        md: 'w-auto gap-2 rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-accent sm:w-full data-[state=active]:bg-selected data-[state=active]:font-semibold',
        sm: 'w-auto gap-2 rounded-md px-2 py-1 text-sm font-medium hover:bg-accent sm:w-full data-[state=active]:bg-selected data-[state=active]:font-semibold',
    },
}

export function TabsList({ variant = 'underline', size = 'md', onBar = false, className, ...props }: ComponentProps<typeof TabsPrimitive.List> & {
    variant?: Variant
    size?: Size
    /** In a PaneHeader: the bar draws the rule, and the tabs fill its height. */
    onBar?: boolean
}) {
    return (
        <ListStyle.Provider value={{ variant, size }}>
            <TabsPrimitive.List data-slot="tabs-list" data-variant={variant}
                className={cn(LIST[variant][size], onBar && 'self-stretch border-b-0 [&>*]:mb-0 [&>*]:self-stretch', className)} {...props} />
        </ListStyle.Provider>
    )
}

export function TabsTrigger({ icon, count, children, className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger> & {
    /** An icon before the label. */
    icon?: ReactNode
    /** A number beside the label (members, agents). */
    count?: number
}) {
    const { variant, size } = useContext(ListStyle)
    return (
        <TabsPrimitive.Trigger data-slot="tabs-trigger"
            className={cn(
                'group/tab flex shrink-0 items-center text-left whitespace-nowrap text-muted-foreground outline-none transition-colors',
                'hover:text-foreground data-[state=active]:text-foreground disabled:pointer-events-none disabled:opacity-50',
                'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-xs',
                TRIGGER[variant][size],
                // Its icon at the text's size.
                '[&_svg]:size-3.5 [&_svg]:shrink-0',
                className,
            )} {...props}>
            {icon}
            {variant === 'vertical' ? <span className="min-w-0 truncate">{children}</span> : children}
            {count !== undefined && (
                <Count value={count} variant="muted" className={variant === 'vertical' ? 'ml-auto' : undefined} />
            )}
        </TabsPrimitive.Trigger>
    )
}

export function TabsContent({ keepMounted = false, className, ...props }: ComponentProps<typeof TabsPrimitive.Content> & {
    /** Stay mounted, hidden, while another tab shows. */
    keepMounted?: boolean
}) {
    return (
        <TabsPrimitive.Content data-slot="tabs-content"
            {...(keepMounted ? { forceMount: true as const } : {})}
            className={cn('min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring', keepMounted && 'data-[state=inactive]:hidden', className)}
            {...props} />
    )
}
