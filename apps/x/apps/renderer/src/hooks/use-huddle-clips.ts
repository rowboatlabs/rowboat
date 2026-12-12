import { useCallback, useEffect, useRef } from 'react'
import { QUICK_LINES, nextLine, type QuickKind } from '@x/spaces-client/dist/huddle-quick.js'

// The quick lines' audio (2026-11-30), fetched when the call starts: main
// keeps them on disk, so only a voice's first huddle makes them. A line that
// isn't ready is simply not said.
export function useHuddleClips(enabled: boolean) {
    const clips = useRef(new Map<string, string>())
    const used = useRef(new Map<QuickKind, number>())
    useEffect(() => {
        if (!enabled) return
        let stopped = false
        void (async () => {
            // In the order they are needed, one at a time: the call itself comes first.
            for (const kind of Object.keys(QUICK_LINES) as QuickKind[]) {
                for (const text of QUICK_LINES[kind]) {
                    if (stopped) return
                    if (clips.current.has(text)) continue
                    try {
                        const { audioBase64, mimeType } = await window.ipc.invoke('huddle:clip', { text })
                        clips.current.set(text, `data:${mimeType};base64,${audioBase64}`)
                    } catch {
                        // Out of credits, or no voice: the same for the rest.
                        return
                    }
                }
            }
        })()
        return () => { stopped = true }
    }, [enabled])

    return useCallback((kind: QuickKind): { text: string; url: string } | null => {
        const text = nextLine(kind, used.current, (t) => clips.current.has(t))
        return text ? { text, url: clips.current.get(text)! } : null
    }, [])
}
