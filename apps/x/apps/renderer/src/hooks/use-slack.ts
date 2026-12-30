import { useEffect, useState, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { SLACK_CONNECTION, isConnectionMember } from '@x/shared/dist/spaces.js'
import { refusalText } from '@/lib/spaces-connections'
import { openSlackPage, slackSignature } from '@/lib/spaces-slack'

// Slack channels (harbor spec §8 Slack channels, 2026-12-10): what Harbor last
// said about Rowboat's Slack app, held for the session. Two stores: per org,
// whether the server has the app, your own connected identities and the
// org's installs (getSlack); per space, the channel it mirrors
// (getSlackMirror). Harbor sends no live event for either, and Slack sends
// the browser back to Harbor rather than to the app, so the screens that
// start a sign-in read getSlack again when the window regains focus.

export interface SlackMirrorState {
    mirror: spaces.SlackMirror | null
    /** False = this server has no Slack app. */
    available: boolean
}

let statuses: ReadonlyMap<string, spaces.SlackStatus> = new Map()
let mirrors: ReadonlyMap<string, SlackMirrorState> = new Map()
const listeners = new Set<() => void>()
/** Orgs whose status is being asked for on a screen's behalf, so two screens opening together ask once. */
const loadingOrgs = new Set<string>()
/** Spaces whose mirror was already asked for, with the Slack member they had then. */
const askedSpaces = new Map<string, string>()

const spaceKey = (orgId: string, spaceId: string) => `${orgId}/${spaceId}`

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

function notify(): void {
    for (const listener of listeners) listener()
}

/** Ask Harbor for the org's Slack status and keep the answer. */
export async function loadSlack(orgId: string): Promise<spaces.SlackStatus> {
    const status = await window.ipc.invoke('spaces:getSlack', { orgId })
    statuses = new Map(statuses).set(orgId, status)
    notify()
    return status
}

/**
 * The org's Slack status as last read, or undefined before the first answer.
 * `load` reads it when the screen mounts and nothing is held yet; a failure
 * (a server that predates the app) leaves it undefined, which every screen
 * reads as "no Slack here", until the next screen asks.
 */
export function useSlack(orgId: string | undefined, { load = false }: { load?: boolean } = {}): spaces.SlackStatus | undefined {
    const all = useSyncExternalStore(subscribe, () => statuses)
    useEffect(() => {
        if (!load || !orgId || statuses.has(orgId) || loadingOrgs.has(orgId)) return
        loadingOrgs.add(orgId)
        void loadSlack(orgId).catch(() => undefined).finally(() => loadingOrgs.delete(orgId))
    }, [load, orgId])
    return orgId ? all.get(orgId) : undefined
}

/**
 * Read the org's status again each time the window regains focus, while a
 * screen that starts a Slack sign-in is open: the person finishes it in their
 * browser and comes back.
 */
export function useSlackOnFocus(reload: () => void): void {
    useEffect(() => {
        const onFocus = () => reload()
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
    }, [reload])
}

/** Ask Harbor which channel a space mirrors and keep the answer. */
export async function loadSlackMirror(orgId: string, spaceId: string): Promise<SlackMirrorState> {
    const answer = await window.ipc.invoke('spaces:getSlackMirror', { orgId, spaceId })
    setSlackMirror(orgId, spaceId, answer)
    return answer
}

/** Keep what a change answered (setSlackMirror's mirror, or null once stopped) without asking again. */
export function setSlackMirror(orgId: string, spaceId: string, state: SlackMirrorState): void {
    mirrors = new Map(mirrors).set(spaceKey(orgId, spaceId), state)
    notify()
}

/** The channel a space mirrors as last read, or undefined before the first answer. */
export function useSlackMirror(orgId: string | undefined, spaceId: string | undefined): SlackMirrorState | undefined {
    const all = useSyncExternalStore(subscribe, () => mirrors)
    return orgId && spaceId ? all.get(spaceKey(orgId, spaceId)) : undefined
}

/** Whether a member is a mirror's: the connection member that posts for Slack people with no connected identity. */
export function isSlackMember(member: Pick<spaces.Member, 'kind' | 'agentKind' | 'agentConnection'> | undefined): boolean {
    return isConnectionMember(member) && member?.agentConnection === SLACK_CONNECTION
}

/**
 * Read a shared space's mirror when it opens, once per session, so the
 * composer can say where messages go. Harbor sends no event for a mirror, but
 * setting one adds its member to the space, stopping it takes the member
 * away, and switching it to another channel swaps the member for a new one
 * (Harbor, 2026-12-10), so a change in the space's Slack member (by any
 * admin, anywhere) reads it again. A failure (a server from before the app)
 * is not retried.
 */
export function useSlackMirrorOf(orgId: string, spaceId: string, members: readonly spaces.Member[], shared: boolean): void {
    const slackMember = members.filter((m) => isSlackMember(m) && !m.deactivatedAt && !m.removedAt).map((m) => m.id).sort().join('|')
    useEffect(() => {
        if (!shared) return
        const k = spaceKey(orgId, spaceId)
        if (askedSpaces.get(k) === slackMember) return
        askedSpaces.set(k, slackMember)
        void loadSlackMirror(orgId, spaceId).catch(() => undefined)
    }, [orgId, spaceId, slackMember, shared])
}

// Signing in with Slack, to connect your own identity or to add the app to a
// workspace. Harbor answers the address; the person finishes in their
// browser, and Slack sends it back to Harbor, which says "return to Rowboat".
// The app gets no callback, so it reads getSlack again when its window
// regains focus (useSlackOnFocus) and offers "Check again"; the wait ends
// when a read shows the list changed.

interface Pending {
    url: string
    /** The identities or installs as they were when the sign-in started. */
    before: string
}

/** Start a Slack sign-in and say whether it is still waiting, judged by `links` (the identities or installs it would change). */
export function useSlackSignIn(orgId: string, kind: 'connect' | 'install', links: readonly { workspace: { id: string }; status: string }[] | undefined) {
    const [pending, setPending] = useState<Pending | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const now = links ? slackSignature(links) : undefined
    const start = async () => {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
            const { authorizeUrl } = await window.ipc.invoke(kind === 'connect' ? 'spaces:connectSlack' : 'spaces:installSlack', { orgId })
            setPending({ url: authorizeUrl, before: now ?? '' })
            openSlackPage(authorizeUrl)
        } catch (err) {
            setError(refusalText(err, kind === 'connect' ? 'Could not start connecting Slack' : 'Could not start adding the app to Slack'))
        } finally {
            setBusy(false)
        }
    }
    return {
        start,
        busy,
        error,
        /** The sign-in address while it has not visibly gone through. */
        waiting: pending && (now === undefined || now === pending.before) ? pending.url : null,
    }
}

