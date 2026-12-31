import { readOnlyMcpToolNames } from '@x/shared/dist/spaces.js'

// What an app may do, said for the person deciding whether to open it or turn
// it on (harbor spec §8 Server apps, 2026-12-26). An app's `tools` are
// agent-face tool names; a person reads them as what the app can see and what
// it can change, as them.

/** `post_message` → "post message": the tool's own name is the plainest true thing to say. */
export function toolLabel(name: string): string {
    return name.replace(/_/g, ' ')
}

export function splitTools(tools: readonly string[]): { reads: string[]; changes: string[] } {
    const reads: string[] = []
    const changes: string[] = []
    for (const name of tools) (readOnlyMcpToolNames.has(name) ? reads : changes).push(name)
    return { reads, changes }
}

/** One line for a card: "Reads and changes things as you · 4 actions". */
export function toolsLine(tools: readonly string[]): string {
    if (tools.length === 0) return 'Uses only its own storage'
    const { reads, changes } = splitTools(tools)
    const what = changes.length === 0 ? 'Reads as you' : reads.length === 0 ? 'Changes things as you' : 'Reads and changes things as you'
    return `${what} · ${tools.length} ${tools.length === 1 ? 'action' : 'actions'}`
}
