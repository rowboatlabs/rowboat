import { useCallback, useEffect, useRef, useState } from 'react'
import { CaptureUpdateAction, convertToExcalidrawElements, exportToBlob, FONT_FAMILY } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform'
import { spaces } from '@x/shared'
import type { HuddleBoard as HuddleBoardT, HuddleBoardShape } from '@x/shared/dist/huddle.js'
import WhiteboardPane from '@/components/spaces/whiteboard-pane'
import { LoadingState } from '@/components/kit/page'
import { Button } from '@/components/kit/button'
import { findSpace, useSpacesOrgs } from '@/hooks/use-spaces'
import { useOrgBoards } from '@/hooks/use-space-boards'
import { useSpaceMembers } from '@/hooks/use-space-members'
import { invokeSpace } from '@/lib/spaces-invoke'
import { boardSummary, huddleBoardPath, planDrawing, type BoardElementLike } from '@/lib/huddle-board'

// The whiteboard in a GPT-Live huddle (2026-12-24, Arjun: "whiteboard something while I'm on the call,
// and the agent can see it … and the agent can draw back as well"; docs/huddles.md). The Space's own
// board pane, beside the call in full view, so the board is a real file in the Space that everyone sees
// and edits live, as from the main window. It loads as its own chunk, as the pane does in the app.

/** What the call does with the open board. */
export interface HuddleBoardHandle {
    /** The board now, for a handover. */
    snapshot: () => Promise<HuddleBoardT>
    /** Adds what the agent drew and brings it into view; how many arrows were left out. */
    draw: (shapes: readonly HuddleBoardShape[]) => { drawn: number; skipped: number }
}

// The picture the backend is shown: big enough to read handwriting, small enough to send each handover.
const IMAGE_MAX_PX = 1200

async function dataUrl(blob: Blob): Promise<string> {
    return await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error ?? new Error('Couldn’t read the picture'))
        reader.readAsDataURL(blob)
    })
}

export default function HuddleBoard({ orgId, spaceId, agentName, boardId, onBoardId, onHandle, onClose }: {
    orgId: string
    spaceId: string
    agentName: string
    /** The call's board, kept by the call so closing and opening it again opens the same one; null until made. */
    boardId: string | null
    onBoardId: (id: string) => void
    /** The handle once the board has loaded; null when it goes. */
    onHandle: (handle: HuddleBoardHandle | null) => void
    onClose: () => void
}) {
    const { orgs, loading } = useSpacesOrgs()
    const org = orgs.find((o) => o.id === orgId)
    const space = org ? findSpace(org, spaceId) : undefined
    const boards = useOrgBoards([{ id: orgId, spaceIds: [spaceId] }]).get(orgId)?.get(spaceId) ?? []
    const members = useSpaceMembers(orgId, spaceId)
    const memberNames = new Map(members.map((m) => [m.id, m.displayName]))
    const [error, setError] = useState<string | null>(null)

    const create = useCallback(async (path: string) => {
        try {
            const { asset } = await invokeSpace('spaces:createAsset', { orgId, spaceId, input: { path, newContent: spaces.EMPTY_WHITEBOARD_CONTENT, reason: 'whiteboard in a huddle' } })
            onBoardId(asset.id)
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Couldn’t make the board')
        }
    }, [orgId, spaceId, onBoardId])

    // A board of its own for the call, made the first time it is opened (the pane's switcher reaches the rest).
    const made = useRef(false)
    useEffect(() => {
        if (made.current || boardId) return
        made.current = true
        // Its state is set only once the board is made, after the round trip.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void create(huddleBoardPath(agentName))
    }, [boardId, create, agentName])

    const name = boardId ? spaces.whiteboardDisplayName(boards.find((b) => b.id === boardId)?.path ?? '') || 'Whiteboard' : 'Whiteboard'
    const nameRef = useRef(name)
    useEffect(() => { nameRef.current = name })

    // The pane keeps the latest of this in a ref, so it needn't keep its identity.
    const onApi = (api: ExcalidrawImperativeAPI | null) => {
        if (!api) return onHandle(null)
        onHandle({
            snapshot: async () => {
                const elements = api.getSceneElements()
                const summary = boardSummary(elements as unknown as BoardElementLike[])
                if (elements.length === 0) return { name: nameRef.current, summary }
                try {
                    const blob = await exportToBlob({
                        elements,
                        appState: { ...api.getAppState(), exportBackground: true, viewBackgroundColor: '#ffffff', exportWithDarkMode: false },
                        files: api.getFiles(),
                        mimeType: 'image/png',
                        maxWidthOrHeight: IMAGE_MAX_PX,
                    })
                    return { name: nameRef.current, summary, image: await dataUrl(blob) }
                } catch {
                    // The shapes alone still say most of it.
                    return { name: nameRef.current, summary }
                }
            },
            draw: (shapes) => {
                const existing = api.getSceneElementsIncludingDeleted()
                const plan = planDrawing(shapes, existing as unknown as BoardElementLike[])
                if (plan.skeletons.length === 0) return { drawn: 0, skipped: plan.skipped }
                // In the boards' own look (whiteboard-pane.tsx's defaults): clean sans text and straight strokes.
                const styled = plan.skeletons.map((sk) => ({
                    ...sk, roughness: 0, fontFamily: FONT_FAMILY.Nunito,
                    ...(sk.label ? { label: { ...(sk.label as object), fontFamily: FONT_FAMILY.Nunito } } : {}),
                }))
                const drawn = convertToExcalidrawElements(styled as unknown as ExcalidrawElementSkeleton[], { regenerateIds: false })
                // Into the person's undo, as their own strokes are: they can take back what the agent drew.
                api.updateScene({ elements: [...existing, ...drawn], captureUpdate: CaptureUpdateAction.IMMEDIATELY })
                api.scrollToContent(drawn, { fitToViewport: true, viewportZoomFactor: 0.8, animate: true })
                return { drawn: plan.ids.length, skipped: plan.skipped }
            },
        })
    }

    if (error) {
        return (
            <div className="flex flex-1 items-center justify-center p-8 text-center">
                <div className="max-w-xs text-base text-muted-foreground">
                    <p>Couldn’t open a whiteboard: {error}</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => { setError(null); void create(huddleBoardPath(agentName)) }}>Try again</Button>
                </div>
            </div>
        )
    }
    if (!org || !space || !boardId) {
        if (!loading && orgs.length > 0 && (!org || !space)) return <div className="flex flex-1 items-center justify-center p-8 text-base text-muted-foreground">This Space isn’t available here.</div>
        return <LoadingState align="center" label="Opening board…" className="flex-1 justify-center" />
    }
    return (
        <WhiteboardPane
            key={boardId}
            org={org}
            space={space}
            boardId={boardId}
            memberNames={memberNames}
            active
            boards={boards.map((b) => ({ id: b.id, path: b.path }))}
            onSelectBoard={onBoardId}
            onCreateBoard={(path) => {
                const existing = boards.find((b) => b.path === path)
                if (existing) onBoardId(existing.id)
                else void create(path)
            }}
            onClose={onClose}
            onApi={onApi}
        />
    )
}
