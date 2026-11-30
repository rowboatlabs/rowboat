// Small words the huddle window shows (2026-12-01).

export const taskCount = (n: number): string => (n === 0 ? 'No tasks yet' : n === 1 ? '1 task' : `${n} tasks`)

/** An activity without the folders: "Read apps/x/thread-pane.tsx" is "Read thread-pane.tsx". */
export const shortDoing = (activity: string): string => activity.replace(/(^|[\s"'`(])(?:[\w.@~-]*\/)+([\w.@-]+)/g, '$1$2')

const COUNTS = ['Nothing', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']

/** The review's headline. */
export const thingsToDo = (n: number): string => (n === 0 ? 'Nothing to do.' : `${COUNTS[n] ?? n} ${n === 1 ? 'thing' : 'things'} to do.`)
