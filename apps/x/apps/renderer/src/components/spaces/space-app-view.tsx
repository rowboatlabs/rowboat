import { useEffect, useMemo, useRef, useState } from 'react'
import { spaces } from '@x/shared'
import { ErrorState, LoadingState } from '@/components/kit/page'
import { useTheme } from '@/contexts/theme-context'
import { invokeSpace } from '@/lib/spaces-invoke'
import { answerAppRequest, appBuildStamp, appDataChanges, type AppBridgeHost } from '@/lib/space-app-bridge'

// A space app, running (harbor spec §5 Space apps, 2026-12-15). Harbor serves
// the app's page to this frame under a policy that gives it no network; the
// sandbox here gives it no origin either, so it cannot reach this page, the
// session, or storage. All it has is the bridge (lib/space-app-bridge.ts).

type State =
    | { kind: 'loading' }
    | { kind: 'error'; message: string }
    | { kind: 'open'; url: string; manifest: spaces.SpaceAppManifest }

export function SpaceAppView({ orgId, space, folder, entries, me }: {
    orgId: string
    space: { id: string; name: string }
    folder: string
    /** The space's listing: the app's data, and the stamp that says its pages changed. */
    entries: spaces.SpacesAssetEntry[]
    me: { id: string; name: string }
}) {
    const { resolvedTheme } = useTheme()
    const [state, setState] = useState<State>({ kind: 'loading' })
    const [attempt, setAttempt] = useState(0)
    const frameRef = useRef<HTMLIFrameElement>(null)
    // An agent that edits the app changes this, and the frame opens again on the new files.
    const stamp = useMemo(() => appBuildStamp(entries, folder), [entries, folder])

    useEffect(() => {
        let cancelled = false
        // The old frame stays up while a rebuilt app loads; only the first open shows the spinner.
        setState((prev) => prev.kind === 'open' ? prev : { kind: 'loading' })
        invokeSpace('spaces:openAppFrame', { orgId, spaceId: space.id, folder })
            .then((opened) => { if (!cancelled) setState({ kind: 'open', url: opened.url, manifest: opened.manifest }) })
            .catch((err) => { if (!cancelled) setState({ kind: 'error', message: err instanceof Error ? err.message : 'Could not open the app' }) })
        return () => { cancelled = true }
    }, [orgId, space.id, folder, stamp, attempt])

    const manifest = state.kind === 'open' ? state.manifest : null
    // The listener reads these as they are when a message comes, not as they were when it was set.
    const live = useRef({ entries, theme: resolvedTheme, me, space })
    live.current = { entries, theme: resolvedTheme, me, space }

    useEffect(() => {
        if (!manifest) return
        const host: AppBridgeHost = {
            folder,
            manifest,
            get theme() { return live.current.theme },
            get space() { return live.current.space },
            get me() { return live.current.me },
            entries: () => live.current.entries,
            readText: (assetId) => invokeSpace('spaces:readAsset', { orgId, spaceId: space.id, assetId }),
        }
        const onMessage = (e: MessageEvent) => {
            const frame = frameRef.current?.contentWindow
            // Only this app's frame is answered. Its origin is opaque, so the window is the check.
            if (!frame || e.source !== frame) return
            void answerAppRequest(e.data, host).then((answer) => { if (answer) frame.postMessage(answer, '*') })
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
    }, [orgId, space.id, folder, manifest])

    const send = (event: spaces.AppBridgeEvent) => frameRef.current?.contentWindow?.postMessage(event, '*')

    const seen = useRef(entries)
    useEffect(() => {
        for (const event of appDataChanges(seen.current, entries, folder)) send(event)
        seen.current = entries
    }, [entries, folder])

    useEffect(() => { send({ rowboat: 1, event: 'theme', theme: resolvedTheme }) }, [resolvedTheme])

    if (state.kind === 'loading') return <LoadingState label="Opening the app…" align="center" className="flex-1" />
    if (state.kind === 'error') {
        return (
            <ErrorState title="Could not open the app" align="center" className="flex-1" onRetry={() => setAttempt((n) => n + 1)}>
                {state.message}
            </ErrorState>
        )
    }
    return (
        <iframe
            ref={frameRef}
            // A new address is a new document: the frame is replaced, never navigated.
            key={state.url}
            src={state.url}
            title={state.manifest.title ?? state.manifest.name}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="min-h-0 w-full flex-1 border-0 bg-background"
        />
    )
}
