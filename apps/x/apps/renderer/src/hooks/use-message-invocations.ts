import { createContext, useContext, useMemo, useState } from 'react'
import type { spaces } from '@x/shared'
import { canActInSpace, useSpaceAccess } from '@/lib/spaces-access'
import { noteInvocations, useAgentCapabilities } from '@/hooks/use-space-invocations'
import { toast } from '@/components/kit/toast'

// What a space's agents are doing, for whatever shows it: the row at the end
// of a thread and the line under a message (invocation-lines.tsx; the row
// since 2026-12-07), and a huddle's task card (2026-12-01).

export interface InvocationsContextValue {
    byMessage: ReadonlyMap<string, spaces.Invocation[]>
    orgId: string
    selfId: string | null
    isAdmin: boolean
}

export const InvocationsContext = createContext<InvocationsContextValue>({ byMessage: new Map(), orgId: '', selfId: null, isAdmin: false })

export const RUNNING: readonly spaces.InvocationState[] = ['working', 'waiting']

/**
 * Whose work an invocation is, in words. An agent member's is its name. A
 * person's own agent on the server (2026-12-24, harbor Invocation.ownAgent)
 * has no member: `agentId` is the person, so it reads "<Name>’s Rowboat",
 * never as the person working.
 */
export function invocationAgentName(invocation: spaces.Invocation, names: ReadonlyMap<string, string>): string {
    const name = names.get(invocation.agentId)
    if (invocation.ownAgent) return name ? `${name}’s Rowboat` : 'Their Rowboat'
    return name ?? 'The agent'
}

export type InvocationAct = { label: 'Cancel' | 'Stop' | 'Stopping…'; stops: boolean; disabled: boolean; run: () => void }

/**
 * Ending one of these. The invoker can cancel a queued one; the invoker or an
 * admin can stop a running one when the agent's connector declared it can
 * stop. Null when there is nothing this person can do.
 */
export function useInvocationAct(list: readonly spaces.Invocation[]): (invocation: spaces.Invocation) => InvocationAct | null {
    const { orgId, selfId, isAdmin } = useContext(InvocationsContext)
    const { writable } = useSpaceAccess()
    const running = list.filter((i) => RUNNING.includes(i.state)).map((i) => i.agentId)
    const caps = useAgentCapabilities(orgId || undefined, running)
    const [busy, setBusy] = useState<string | null>(null)

    const cancel = async (invocation: spaces.Invocation) => {
        if (!canActInSpace(orgId, invocation.conversation.spaceId)) return
        setBusy(invocation.id)
        try {
            const { invocation: updated } = await window.ipc.invoke('spaces:cancelInvocation', { orgId, invocationId: invocation.id })
            noteInvocations(orgId, invocation.conversation.spaceId, [updated])
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not stop it')
        } finally {
            setBusy(null)
        }
    }

    return (invocation) => {
        const mine = invocation.trigger.authorId === selfId
        const run = () => void cancel(invocation)
        if (writable && mine && (invocation.state === 'queued' || invocation.state === 'pending')) {
            return { label: 'Cancel', stops: false, disabled: busy === invocation.id, run }
        }
        // A folded steer is stopped with its turn (2026-11-05): Stop sits on the turn's own line.
        if (writable && RUNNING.includes(invocation.state) && !invocation.steers && (mine || isAdmin) && caps.get(invocation.agentId)?.stop === true) {
            return { label: invocation.stopRequested ? 'Stopping…' : 'Stop', stops: true, disabled: busy === invocation.id || !!invocation.stopRequested, run }
        }
        return null
    }
}

const RANK: Partial<Record<spaces.InvocationState, number>> = { working: 0, pending: 1, queued: 2 }

/** Each agent at work in a thread, once: its working turn, else the turn it will start next. Folded follow-ups ride their turn. */
export function atWork(byMessage: ReadonlyMap<string, spaces.Invocation[]>, threadRootId: string): spaces.Invocation[] {
    const byAgent = new Map<string, spaces.Invocation>()
    for (const list of byMessage.values()) {
        for (const invocation of list) {
            const rank = RANK[invocation.state]
            if (rank === undefined || invocation.steers || invocation.conversation.threadRootId !== threadRootId) continue
            const held = byAgent.get(invocation.agentId)
            if (!held || rank < RANK[held.state]! || (rank === RANK[held.state] && invocation.createdAt < held.createdAt)) byAgent.set(invocation.agentId, invocation)
        }
    }
    return [...byAgent.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** On a message's replies line, in place of "Last reply": the agents at work in its thread, if any (2026-12-12). */
export function useThreadAtWork(threadRootId: string): spaces.Invocation[] {
    const { byMessage } = useContext(InvocationsContext)
    return useMemo(() => atWork(byMessage, threadRootId), [byMessage, threadRootId])
}

/** The agents with a row at the end of this thread, so a typing line doesn't say it twice. */
export function useAgentsAtWork(threadRootId: string): string[] {
    const { byMessage } = useContext(InvocationsContext)
    return useMemo(() => atWork(byMessage, threadRootId).map((i) => i.agentId), [byMessage, threadRootId])
}

/** A connector's line as a sentence of its own: "is running tests" reads "Running tests". */
export function sentence(activity: string | undefined): string {
    const said = (activity ?? '').trim().replace(/^is\s+/, '')
    return said.charAt(0).toUpperCase() + said.slice(1)
}

// Rowboat's own tools, as what the agent is doing (2026-12-12, Gagan in rowboat: the row said
// "mimi is using mcp__rowboat__post_message"). Connectors report a tool they don't know by its name.
const ROWBOAT_TOOLS: Record<string, string> = {
    post_message: 'Posting an update', edit_message: 'Editing its message', react: 'Reacting',
    read_thread: 'Reading the thread', read_stream: 'Reading the channel', read_activity: 'Catching up',
    search_space: 'Searching the space', read_graph: 'Checking what the space knows',
    read_asset: 'Reading a file', list_assets: 'Looking through files', asset_history: 'Reading a file\u2019s history', diff: 'Comparing versions',
    create_asset: 'Writing a file', propose_change: 'Editing a file',
    create_task: 'Opening a task', update_task: 'Updating a task', take_task: 'Taking a task', read_task: 'Reading a task', list_tasks: 'Looking at tasks', list_my_tasks: 'Looking at its tasks',
    create_calendar_entry: 'Adding to the calendar', update_calendar_entry: 'Updating the calendar', list_calendar_entries: 'Checking the calendar',
    create_topic: 'Naming the thread', manage_topic: 'Renaming the thread',
    list_members: 'Looking up people', list_spaces: 'Looking up spaces', open_direct: 'Opening a DM',
}

/** "Using mcp__rowboat__post_message" → "Writing a reply"; another server's tool → "Using Linear". */
function toolWords(activity: string | undefined): string | undefined {
    const m = /^(?:is\s+)?using\s+mcp__([A-Za-z0-9-]+)__([A-Za-z0-9_-]+)/i.exec((activity ?? '').trim())
    if (!m) return undefined
    const [, server, tool] = m
    if (server!.toLowerCase() === 'rowboat') return ROWBOAT_TOOLS[tool!] ?? `Using ${tool!.replace(/_/g, ' ')}`
    const app = server!.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    return `Using ${app}`
}

// What a command is for, in everyday words (2026-12-12, Gagan in rowboat: "show something related to
// what it's doing, but not purely technical"). First match wins; the exact command stays in the history.
const COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
    [/\bgh\s+pr\s+create\b/, 'Opening a pull request'],
    [/\bgh\s+pr\s+(checks|view|status)\b|\bgh\s+run\b/, 'Checking CI'],
    [/\bgh\s+pr\s+merge\b/, 'Merging a pull request'],
    [/\bgit\s+push\b/, 'Pushing changes'],
    [/\bgit\s+commit\b/, 'Committing changes'],
    [/\bgit\s+(pull|fetch|rebase|merge)\b/, 'Syncing with the latest code'],
    [/\bgit\s+(checkout|switch)\b/, 'Switching branches'],
    [/\bgit\s+(diff|log|show|status|blame)\b/, 'Looking at the changes'],
    [/\bgit\s+clone\b/, 'Getting the code'],
    [/\b(vitest|jest|pytest|mocha|playwright)\b|\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\bgo\s+test\b|\bcargo\s+test\b/, 'Running the tests'],
    [/\btsc\b|\btypecheck\b|\bmypy\b/, 'Checking types'],
    [/\beslint\b|\bprettier\b|\b(npm|pnpm|yarn)\s+(run\s+)?lint\b|\bruff\b/, 'Checking the code style'],
    [/\b(npm|pnpm|yarn|bun)\s+(i|install|add)\b|\bpip\s+install\b/, 'Installing packages'],
    [/\b(npm|pnpm|yarn|bun)\s+(run\s+)?(build|dev)\b|\bvite\b|\bcargo\s+build\b|\bmake\b/, 'Building the app'],
    [/\b(rg|grep|ag|find|fd)\b/, 'Searching the code'],
    [/\b(cat|head|tail|sed\s+-n|less)\b/, 'Reading files'],
    [/\b(curl|wget)\b/, 'Fetching from the web'],
    [/\b(chrome|chromium|playwright|puppeteer)\b|--screenshot\b/, 'Taking a screenshot'],
    [/\bffmpeg\b/, 'Making a video'],
    [/\b(docker|kubectl)\b/, 'Working with containers'],
    [/\b(ls|tree)\b/, 'Looking around the project'],
]

/** A command as what it is for; one it can't place reads as running a command. */
function commandWords(command: string): string {
    return COMMANDS.find(([pattern]) => pattern.test(command))?.[1] ?? 'Running a command'
}

/**
 * The activity line in plain words (2026-12-07): connectors send what their
 * agent runs, commands and full paths included. The row says what kind of
 * thing it is doing, a file by its name, and leaves the command to the
 * history behind it.
 */
export function plainActivity(activity: string | undefined): string {
    const tool = toolWords(activity)
    if (tool) return tool
    let said = sentence(activity)
    const code = said.indexOf('`')
    if (code >= 0) {
        said = said.slice(0, code).replace(/[\s:·-]+$/, '')
        if (/^running$/i.test(said)) said = commandWords(activity!.slice(activity!.indexOf('`') + 1).replace(/`[^`]*$/, ''))
    }
    said = said.replace(/(?:[^\s/]*\/)+([^\s/]+)/g, '$1')
    return said || 'Working'
}

