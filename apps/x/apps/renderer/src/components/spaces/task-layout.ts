import { t } from '@/i18n'
// How a page of tasks is laid out, and what it remembers on the device
// (2026-12-20, "common cal and tasks" in rowboat): a space's Tasks tab
// (space-tasks-view.tsx) and the Activity page's Tasks tab across spaces
// (activity-tasks.tsx) offer the same three views and keep the same choice,
// so someone who reads tasks as a list opens every page of them as a list.

export type TasksLayout = 'board' | 'list' | 'done'

export function getTaskLayouts(): Array<{ value: TasksLayout; label: string }> {
    return [
        { value: 'board', label: t('tasks.layoutBoard') },
        { value: 'list', label: t('tasks.layoutList') },
        { value: 'done', label: t('tasks.layoutDone') },
    ]
}

export const LAYOUTS: Array<{ value: TasksLayout; label: string }> = [
    { value: 'board', label: 'Board' },
    { value: 'list', label: 'List' },
    // The done log (2026-12-01): what got done here, with what came of it. The Done column says that it is done; this says what was.
    { value: 'done', label: 'Done' },
]
/** The view a person last chose, kept on the device, as the calendar's is: someone who reads tasks as a list opens every space's as a list. */
export const LAYOUT_KEY = 'rowboat:spaces:tasks-view'
/** Mine, and the List's folded groups, kept on the device the same way. */
export const MINE_KEY = 'rowboat:spaces:tasks-mine'
export const FOLDED_KEY = 'rowboat:spaces:tasks-folded'

export function stored<T>(key: string, read: (raw: string | null) => T): T {
    try { return read(localStorage.getItem(key)) } catch { return read(null) }
}
export function store(key: string, value: string): void {
    try { localStorage.setItem(key, value) } catch { /* storage is off: the choice lasts the session */ }
}
// 'columns', the Board's name until 2026-12-13, falls through to the Board.
export const storedLayout = (): TasksLayout => stored(LAYOUT_KEY, (raw) => (raw === 'list' || raw === 'done' ? raw : 'board'))
