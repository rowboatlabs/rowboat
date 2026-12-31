import dayGridPlugin from '@fullcalendar/react/daygrid'
import interactionPlugin from '@fullcalendar/react/interaction'
import classicThemePlugin from '@fullcalendar/react/themes/classic'
import timeGridPlugin from '@fullcalendar/react/timegrid'
import { t } from '@/i18n'

// What the calendar grids share (2026-12-19, "common cal and tasks" in
// rowboat): a space's Calendar tab (space-calendar-view.tsx) and the Activity
// page's calendar of every space (activity-calendar.tsx) are the same grid,
// with the same views, the same remembered choice and the same drawing rules.
// The block itself is EventBlock, beside the space's view.

export type GridView = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay'

export function getCalendarViews(): Array<{ value: GridView; label: string }> {
    return [
        { value: 'dayGridMonth', label: t('time.periodMonth') },
        { value: 'timeGridWeek', label: t('time.periodWeek') },
        { value: 'timeGridDay', label: t('time.periodDay') },
    ]
}

export const VIEWS: Array<{ value: GridView; label: string }> = [
    { value: 'dayGridMonth', label: 'Month' },
    { value: 'timeGridWeek', label: 'Week' },
    { value: 'timeGridDay', label: 'Day' },
]
/** The view a person last chose, kept on the device: someone who plans by week opens every space's calendar by week. */
export const VIEW_KEY = 'rowboat:spaces:calendar-view'
export const PLUGINS = [classicThemePlugin, dayGridPlugin, timeGridPlugin, interactionPlugin]

export function storedView(): GridView {
    try {
        const stored = localStorage.getItem(VIEW_KEY)
        if (VIEWS.some((v) => v.value === stored)) return stored as GridView
    } catch { /* storage is off: the default view */ }
    return 'dayGridMonth'
}

/**
 * How tall an event with no end is drawn in the week and day views, in
 * minutes (2026-11-30): one slot, enough for a line of text and a click.
 * Drawing only. Harbor keeps no end for it.
 */
export const NO_END_MINUTES = 30
/**
 * How many events share a column side by side before the rest fold into
 * "+N more" (2026-11-30). Five agents starting at nine each got a fifth of a
 * day's column, which is an avatar and nothing else; two still read.
 */
export const SIDE_BY_SIDE_MAX = 2

/**
 * Where an event's popover hangs: beside the click, at the block's height.
 * A block in the day view is as wide as the grid, and a popover anchored to
 * the whole of it has nowhere to go but over the sidebar.
 */
export function beside(block: DOMRect, clickX?: number): DOMRect {
    const x = clickX && clickX >= block.left && clickX <= block.right ? clickX : block.left + Math.min(block.width, 180)
    return new DOMRect(x, block.top, 0, block.height)
}
