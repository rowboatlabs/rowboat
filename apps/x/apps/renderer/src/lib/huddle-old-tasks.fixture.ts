// The tasks message a huddle posted in its thread until 2026-12-19, when the
// review after the call went and huddles stopped posting one. Threads from
// before still hold it and its card still reads it, so the tests for that
// card write it here, word for word as spaces-client's huddle-post.ts did.

type OldTask = { kind: 'pr' | 'issue'; title: string; detail: string; quote: string; asked: boolean }

export function oldHuddleTasksBody(agent: { id: string; name: string }, tasks: OldTask[]): string {
    const items = tasks.map((t, i) => {
        const lines = [`${i + 1}. **${t.kind === 'pr' ? 'PR' : 'Issue'}:** ${t.title}`]
        if (t.detail) lines.push(`   ${t.detail}`)
        if (t.quote) lines.push(`   > ${t.quote}`)
        return lines.join('\n')
    })
    return [
        `[@${agent.name}](#member:${agent.id}) here are the tasks from our huddle, approved. Work through them one at a time, in order:`,
        items.join('\n'),
        'For each one: first check there is no open PR or issue for it already (link that one instead of making another), then do it, and say "Done: <number>. <title>" with the link on its own line before you start the next.',
    ].join('\n\n')
}
