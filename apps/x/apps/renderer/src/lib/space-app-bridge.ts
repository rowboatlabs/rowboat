import { spaces } from '@x/shared'

// A space app's bridge, the client's side (harbor spec §5 Space apps,
// 2026-12-15). The app's frame is sandboxed and has no network: it asks by
// postMessage and this answers as the member who is looking, from the space's
// own listing and reads. Only the app's `data/` folder is in reach, so what an
// agent wrote into an app can read nothing else in the space.

type Entry = Pick<spaces.SpacesAssetEntry, 'id' | 'path' | 'version' | 'updatedAt' | 'state' | 'blob'>

export interface AppBridgeHost {
    folder: string
    manifest: spaces.SpaceAppManifest
    theme: spaces.AppTheme
    space: { id: string; name: string }
    me: { id: string; name: string }
    /** The space's current listing. */
    entries: () => readonly Entry[]
    readText: (assetId: string) => Promise<{ content: string; version: number }>
}

/** The app's live data files, by their path inside `data/`. */
export function appDataFiles(entries: readonly Entry[], folder: string): Map<string, Entry> {
    const prefix = spaces.appDataPrefix(folder)
    const files = new Map<string, Entry>()
    for (const entry of entries) {
        if (!entry.state && entry.path.startsWith(prefix)) files.set(entry.path.slice(prefix.length), entry)
    }
    return files
}

/** What changed in an app's data between two listings: the events its frame is sent. */
export function appDataChanges(before: readonly Entry[], after: readonly Entry[], folder: string): spaces.AppBridgeEvent[] {
    const was = appDataFiles(before, folder)
    const now = appDataFiles(after, folder)
    const events: spaces.AppBridgeEvent[] = []
    for (const [path, entry] of now) {
        const old = was.get(path)
        if (!old || old.id !== entry.id || old.version !== entry.version) events.push({ rowboat: 1, event: 'data.changed', path })
    }
    for (const path of was.keys()) if (!now.has(path)) events.push({ rowboat: 1, event: 'data.changed', path, deleted: true })
    return events
}

/**
 * A stamp of everything the frame was served: the manifest and `dist/`. When
 * it changes (an agent edited the app) the frame is opened again.
 */
export function appBuildStamp(entries: readonly Entry[], folder: string): string {
    const root = `apps/${folder}/`
    return entries
        .filter((e) => !e.state && (e.path === spaces.appManifestPath(folder) || e.path.startsWith(`${root}dist/`)))
        .map((e) => `${e.id}:${e.version}`)
        .sort()
        .join(',')
}

/** Answer one message from the frame; null when it is not a bridge request (and so gets no answer). */
export async function answerAppRequest(message: unknown, host: AppBridgeHost): Promise<spaces.AppBridgeResponse | null> {
    const parsed = spaces.AppBridgeRequest.safeParse(message)
    if (!parsed.success) {
        // A request this client does not know still gets an answer, so the app's promise settles.
        const id = (message as { rowboat?: unknown; id?: unknown } | null)?.rowboat === 1 ? (message as { id?: unknown }).id : undefined
        return typeof id === 'number' ? { rowboat: 1, id, ok: false, error: 'This version of Rowboat does not support that request.' } : null
    }
    const request = parsed.data
    const ok = (result: spaces.AppBridgeResults[keyof spaces.AppBridgeResults]): spaces.AppBridgeResponse => ({ rowboat: 1, id: request.id, ok: true, result })
    const fail = (error: string): spaces.AppBridgeResponse => ({ rowboat: 1, id: request.id, ok: false, error })
    switch (request.method) {
        case 'app':
            return ok({
                name: host.manifest.name,
                title: host.manifest.title ?? host.manifest.name,
                description: host.manifest.description,
                theme: host.theme,
                space: host.space,
            })
        case 'me':
            return ok(host.me)
        case 'data.list':
            return ok({
                files: [...appDataFiles(host.entries(), host.folder)]
                    .map(([path, e]) => ({ path, version: e.version, updatedAt: e.updatedAt }))
                    .sort((a, b) => a.path.localeCompare(b.path)),
            })
        case 'data.read': {
            const entry = appDataFiles(host.entries(), host.folder).get(request.params.path)
            if (!entry) return fail(`No such file: data/${request.params.path}`)
            if (entry.blob) return fail(`data/${request.params.path} is not a text file`)
            try {
                const read = await host.readText(entry.id)
                return ok({ path: request.params.path, content: read.content, version: read.version, updatedAt: entry.updatedAt })
            } catch (err) {
                return fail(err instanceof Error ? err.message : 'Could not read the file')
            }
        }
    }
}
