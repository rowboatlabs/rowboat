// Small words the huddle window shows (2026-12-01).

/** How many tasks and threads the call has started, over its list (2026-12-20). */
export const startedCount = (n: number): string => (n === 0 ? 'Nothing started yet' : `${n} started`)

/** An activity without the folders: "Read apps/x/thread-pane.tsx" is "Read thread-pane.tsx". */
export const shortDoing = (activity: string): string => activity.replace(/(^|[\s"'`(])(?:[\w.@~-]*\/)+([\w.@-]+)/g, '$1$2')

/** A running agent's activity as a line of its own: "is running `npm test`" is "Running npm test". */
export function doingLine(activity: string): string {
    const plain = shortDoing(activity).replace(/^is\s+/, '').replace(/`/g, '').trim()
    return plain.charAt(0).toUpperCase() + plain.slice(1)
}

/** What a link is, short: "PR #1460", "Issue #12", else its site. */
export function linkLabel(link: string): string {
    const github = /github\.com\/[^/]+\/[^/]+\/(pull|issues)\/(\d+)/.exec(link)
    if (github) return `${github[1] === 'pull' ? 'PR' : 'Issue'} #${github[2]}`
    try {
        return new URL(link).hostname.replace(/^www\./, '')
    } catch {
        return 'Link'
    }
}

/** "All three done", for the end of a huddle's tasks. */
export const allDone = (n: number): string => (n === 1 ? 'Done' : n === 2 ? 'Both done' : `All ${(COUNTS[n] ?? String(n)).toLowerCase()} done`)

/** "2 pull requests, 1 issue". */
export function madeOf(tasks: ReadonlyArray<{ kind: 'pr' | 'issue' }>): string {
    const prs = tasks.filter((t) => t.kind === 'pr').length
    const issues = tasks.length - prs
    return [prs > 0 && `${prs} pull ${prs === 1 ? 'request' : 'requests'}`, issues > 0 && `${issues} ${issues === 1 ? 'issue' : 'issues'}`].filter(Boolean).join(', ')
}

const COUNTS = ['Nothing', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
