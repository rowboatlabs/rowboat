import { useEffect, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'

// A server's own apps (harbor spec §8 Server apps, 2026-12-26), per org: the
// list the sidebar and the Apps page both draw, and which app is open. Harbor
// says only that the apps changed (`apps_changed`), so the list is read again.

interface OrgApps {
    apps: spaces.App[]
    loaded: boolean
    error?: string
}

const EMPTY: OrgApps = { apps: [], loaded: false }
// Which app is open has no address of its own (the Apps page is one org view), so a reload would drop back to the
// list: it is kept for the tab's life instead.
const OPEN_KEY = 'spaces:open-apps'
let state: ReadonlyMap<string, OrgApps> = new Map()
/** The app open on each org's Apps page, and which version: absent, the page shows its list. */
let open: ReadonlyMap<string, OpenApp> = readOpen()
const listeners = new Set<() => void>()
const loading = new Set<string>()

export interface OpenApp {
    appId: string
    /** A draft being previewed; absent, the version that is turned on. */
    version?: number
}

function emit(): void {
    for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
    listeners.add(l)
    return () => { listeners.delete(l) }
}

export async function refreshOrgApps(orgId: string): Promise<void> {
    if (!orgId || loading.has(orgId)) return
    loading.add(orgId)
    try {
        const { apps } = await window.ipc.invoke('spaces:listApps', { orgId })
        state = new Map(state).set(orgId, { apps, loaded: true })
    } catch (err) {
        // A server that predates apps answers 404: it has none, which is not an error to show.
        const missing = err instanceof Error && /not.?found|404/i.test(err.message)
        state = new Map(state).set(orgId, { apps: state.get(orgId)?.apps ?? [], loaded: true, ...(missing ? {} : { error: err instanceof Error ? err.message : 'Could not load apps' }) })
    } finally {
        loading.delete(orgId)
        emit()
    }
}

/** Put one app's new state in the list at once, ahead of the frame that follows a write. */
export function putOrgApp(orgId: string, app: spaces.App): void {
    const current = state.get(orgId) ?? EMPTY
    const apps = current.apps.some((a) => a.id === app.id) ? current.apps.map((a) => (a.id === app.id ? app : a)) : [app, ...current.apps]
    state = new Map(state).set(orgId, { ...current, apps })
    emit()
}

export function useOrgApps(orgId: string, load = true): OrgApps {
    const all = useSyncExternalStore(subscribe, () => state)
    useEffect(() => {
        if (load && orgId && !state.has(orgId)) void refreshOrgApps(orgId)
    }, [orgId, load])
    return all.get(orgId) ?? EMPTY
}

/** The apps an admin turned on, as the sidebar lists them: by name. */
export function enabledApps(apps: readonly spaces.App[]): spaces.App[] {
    return apps.filter((a) => a.enabled).sort((a, b) => a.enabled!.name.localeCompare(b.enabled!.name))
}

export function openOrgApp(orgId: string, target: OpenApp | null): void {
    const next = new Map(open)
    if (target) next.set(orgId, target)
    else next.delete(orgId)
    open = next
    try { sessionStorage.setItem(OPEN_KEY, JSON.stringify([...next])) } catch { /* no storage: the app is open until a reload */ }
    emit()
}

function readOpen(): ReadonlyMap<string, OpenApp> {
    try {
        const stored = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? '[]') as unknown
        if (!Array.isArray(stored)) return new Map()
        const entries = stored.filter((e): e is [string, OpenApp] => Array.isArray(e) && typeof e[0] === 'string' && typeof (e[1] as OpenApp | null)?.appId === 'string'
            && ((e[1] as OpenApp).version === undefined || typeof (e[1] as OpenApp).version === 'number'))
        return new Map(entries.map(([orgId, app]) => [orgId, { appId: app.appId, ...(app.version !== undefined ? { version: app.version } : {}) }]))
    } catch {
        return new Map()
    }
}

export function useOpenOrgApp(orgId: string): OpenApp | undefined {
    return useSyncExternalStore(subscribe, () => open).get(orgId)
}
