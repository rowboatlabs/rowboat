import { invokeSpace } from '@/lib/spaces-invoke'
import { useSpaceAccess, canActInSpace } from '@/lib/spaces-access'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Link as LinkIcon, PenTool, X } from 'lucide-react'
import {
    CaptureUpdateAction,
    Excalidraw,
    FONT_FAMILY,
    getSceneVersion,
    MainMenu,
    reconcileElements,
    restoreElements,
    WelcomeScreen,
} from '@excalidraw/excalidraw'
// Exception (styles/theme.css, cascade layers): Excalidraw's CSS stays unlayered,
// with our skin over it (whiteboard.css says why).
import '@excalidraw/excalidraw/index.css'
import './whiteboard.css'
import type {
    Collaborator,
    ExcalidrawImperativeAPI,
    SocketId,
} from '@excalidraw/excalidraw/types'
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile'
import { spaces } from '@x/shared'
import { cn } from '@/lib/utils'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { avatarColorClass, blobAppUrl, fetchBlob } from '@/lib/spaces-presentation'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { createBoardSaver, type BoardSaver } from '@/lib/whiteboard-saver'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { useTheme } from '@/contexts/theme-context'
import { useSpaceLive, type OrgWithSpaces } from '@/hooks/use-spaces'
import { LoadingState } from '@/components/kit/page'

// A shared board (Excalidraw), synced Excalidraw's own way on top of the
// spaces live channel: per-element last-writer-wins. Every element carries
// {version, versionNonce}; edits broadcast only the elements whose version
// advanced; receivers run reconcileElements (higher version wins, local
// in-progress edits protected) and apply with captureUpdate NEVER so remote
// strokes stay out of local undo. A full-scene rebroadcast every 20s and the
// snapshot reconciliation heal any dropped frame — ephemeral loss costs
// smoothness, never data.
//
// Durability is the normal asset path: the scene serializes to a standard
// .excalidraw JSON blob (images embedded as dataURLs, so the file stands
// alone for agents and exports) proposed against the board's asset version.
// Stale binary proposes always conflict (contract), so on conflict we pull
// the winner, reconcile, and re-propose — excalidraw.com's merge-on-save
// transaction expressed in the propose contract. Only the editor saves
// (dirty flag), so idle viewers never write.
//
// When a write is ALLOWED lives in lib/whiteboard-saver.ts, because the
// timing here is treacherous: Excalidraw hands out its imperative API from
// the constructor with a still-empty scene, hydrates initialData async (the
// hydration itself fires onChange), and swaps in a fresh empty scene on
// unmount while the API keeps answering. Read the scene at the wrong moment
// and you persist {"elements":[]} over a real board — which shipped. The
// saver exists only after the snapshot loads and serializes the last scene
// it accepted, never a live API read.
//
// Images are disabled (UIOptions.tools.image=false gates the toolbar, paste
// AND drop inside Excalidraw): boards are shapes + text only, which keeps
// every snapshot a small agent-readable TEXT asset with no side-band bytes.

declare global {
    interface Window {
        EXCALIDRAW_ASSET_PATH?: string | string[]
    }
}
// Self-hosted fonts (vite.config.ts copies/serves them) — without this the
// editor falls back to a CDN, which a desktop app can't rely on offline.
// The web app is served from a domain and its paths are deep (/<org>/s/…),
// so its fonts sit at the root, not next to the page (2026-10-12).
window.EXCALIDRAW_ASSET_PATH = LOCAL_RUNTIME ? './excalidraw-assets/' : '/excalidraw-assets/'

const CURSOR_SYNC_MS = 33 // ~30fps, Excalidraw's own cadence
const FULL_SYNC_MS = 20_000 // periodic full-scene self-heal
const SAVE_AFTER_MS = 15_000 // snapshot throttle once the board exists
const HEARTBEAT_MS = 20_000
const COLLABORATOR_TTL_MS = 65_000 // ~3 missed heartbeats

type LoadState =
    | { phase: 'loading' }
    | { phase: 'ready'; elements: OrderedExcalidrawElement[] }
    | { phase: 'error'; message: string }

interface SnapshotJson {
    elements?: unknown[]
}

function blobUrl(orgId: string, spaceId: string, hash: string): string {
    return blobAppUrl({ orgId, spaceId }, hash)
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    return btoa(binary)
}

function parseSnapshot(raw: string): SnapshotJson | null {
    try {
        const data = JSON.parse(raw) as SnapshotJson
        return data && Array.isArray(data.elements) ? data : null
    } catch {
        return null
    }
}

function initials(name: string | null | undefined): string {
    const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) return '?'
    return ((parts[0][0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase()
}

/** A board as the switcher lists it: the asset id (identity) and its display path. */
export interface BoardListing {
    id: string
    path: string
}

export default function WhiteboardPane({ org, space, boardId, memberNames, active, boards, onSelectBoard, onCreateBoard, onClose, onApi }: {
    org: OrgWithSpaces
    space: spaces.Space
    /** The board's ASSET ID — the collab channel, the frames and the snapshot saves all key on it. */
    boardId: string
    memberNames: ReadonlyMap<string, string>
    /** False while the pane is on screen but the app shows another section. */
    active: boolean
    /** Every board in the space — the name chip's switcher list. */
    boards: BoardListing[]
    onSelectBoard: (assetId: string) => void
    /** Create by path (SpacePane owns the createAsset and opens the result by id). */
    onCreateBoard: (path: string) => void
    /** Closes the board's column; the chat takes the width. */
    onClose: () => void
    /**
     * The editor, once the board has loaded, and null when it goes (2026-12-24): the huddle reads the
     * board to show the agent and draws what the agent drew. Never before the snapshot is in the scene.
     */
    onApi?: (api: ExcalidrawImperativeAPI | null) => void
}) {
    const { member, writable } = useSpaceAccess()
    const { resolvedTheme } = useTheme()
    const [load, setLoad] = useState<LoadState>({ phase: 'loading' })
    const [retryTick, setRetryTick] = useState(0)
    /** Render mirror of collaboratorsRef — drives the top-right avatar stack. */
    const [liveCollabs, setLiveCollabs] = useState<Collaborator[]>([])
    const [switcherOpen, setSwitcherOpen] = useState(false)
    /** The board's display path as the read record has it (a rename updates it on the next read). */
    const [readPath, setReadPath] = useState<string | null>(null)
    const boardPath = readPath ?? boards.find((b) => b.id === boardId)?.path ?? spaces.DEFAULT_WHITEBOARD_PATH

    // The chip's list: every board plus this one (a just-created board can
    // beat the entries refresh), by display name.
    const allBoards = [...(boards.some((b) => b.id === boardId) ? boards : [{ id: boardId, path: boardPath }, ...boards])]
        .sort((a, b) => spaces.whiteboardDisplayName(a.path).localeCompare(spaces.whiteboardDisplayName(b.path)))

    const submitNewBoard = (name: string) => {
        const path = spaces.whiteboardPathForName(name)
        if (!path) return
        setSwitcherOpen(false)
        // A taken name just opens that board; a new one is created by path.
        const taken = allBoards.find((b) => b.path === path)
        if (taken) { if (taken.id !== boardId) onSelectBoard(taken.id) }
        else if (writable) onCreateBoard(path)
    }

    const apiRef = useRef<ExcalidrawImperativeAPI | null>(null)
    /** Per-pane identity: the relay echoes our own frames back; this is how we drop them. */
    const clientIdRef = useRef<string>(crypto.randomUUID())
    /** elementId → last version we broadcast (diff gate, Excalidraw's broadcastedElementVersions). */
    const broadcastVersionsRef = useRef(new Map<string, number>())
    /**
     * Persistence for the loaded board — null until the snapshot arrives, so
     * nothing can save (or broadcast) an uninitialized scene. Recreated per
     * load; the old saver is flushed + disposed on the way out.
     */
    const saverRef = useRef<BoardSaver | null>(null)
    const cursorSentAtRef = useRef(0)
    const fullSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const collaboratorsRef = useRef(new Map<string, { collab: Collaborator; lastSeen: number }>())
    const activeRef = useRef(active)
    activeRef.current = active
    const memberNamesRef = useRef(memberNames)
    memberNamesRef.current = memberNames

    const send = (payload: spaces.SpacesWhiteboardPayload) => {
        if (!canActInSpace(org.id, space.id)) return
        void invokeSpace('spaces:whiteboard', { orgId: org.id, spaceId: space.id, boardId, payload })
            .catch(() => {}) // fire-and-forget like presence; full sync heals
    }

    // ------------------------------------------------------------------
    // Load: the latest snapshot. A board exists before it opens (creating
    // one is a createAsset), so an id the org does not answer to is an
    // error state, never an empty scene to draw into.
    // ------------------------------------------------------------------
    useEffect(() => {
        let cancelled = false
        const clientId = clientIdRef.current
        setLoad({ phase: 'loading' })
        // The previous editor (if any) is unmounting; its API keeps answering
        // with a fresh EMPTY scene, so nothing may read through it anymore.
        apiRef.current = null
        broadcastVersionsRef.current = new Map()
        /** The snapshot is in hand — only now does a saver (and any write path) exist. */
        const adopt = (version: number, elements: OrderedExcalidrawElement[]) => {
            for (const el of elements) broadcastVersionsRef.current.set(el.id, el.version)
            if (!writable) return
            saverRef.current = createBoardSaver({
                baseVersion: version,
                elements,
                sceneVersion: getSceneVersion(elements),
                saveDelayMs: SAVE_AFTER_MS,
                io: { propose: proposeSnapshot, pullAndReconcile: pullSnapshot },
            })
        }
        void (async () => {
            try {
                const res = await invokeSpace('spaces:readAsset', { orgId: org.id, spaceId: space.id, assetId: boardId })
                if (cancelled) return
                setReadPath(res.path)
                let snapshot: SnapshotJson | null = null
                if (res.blob) {
                    const resp = await fetchBlob(blobUrl(org.id, space.id, res.blob.hash))
                    if (!resp.ok) throw new Error('could not fetch the board snapshot')
                    snapshot = parseSnapshot(await resp.text())
                } else if (res.content.trim()) {
                    snapshot = parseSnapshot(res.content)
                }
                if (cancelled) return
                const elements = snapshot
                    ? (restoreElements(snapshot.elements as Parameters<typeof restoreElements>[0], null) as unknown as OrderedExcalidrawElement[])
                    : []
                adopt(res.version, elements)
                setLoad({ phase: 'ready', elements })
            } catch (err) {
                if (cancelled) return
                setLoad({ phase: 'error', message: err instanceof Error ? err.message : String(err) })
            }
        })()
        return () => {
            cancelled = true
            if (fullSyncTimerRef.current) {
                clearTimeout(fullSyncTimerRef.current)
                fullSyncTimerRef.current = null
            }
            // Leaving the board: tell peers, flush edits the save timer hadn't
            // gotten to, and make sure this session can never write again
            // (best effort — peers hold the scene live, and their saves
            // persist it even if this one loses the race).
            const saver = saverRef.current
            saverRef.current = null
            if (saver) {
                if (canActInSpace(org.id, space.id)) saver.flush()
                saver.dispose()
            }
            send({ t: 'idle', clientId, state: 'away' })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [org.id, space.id, boardId, retryTick, writable])

    // ------------------------------------------------------------------
    // Outbound: diff broadcasts from onChange, the periodic full sync,
    // cursors from onPointerUpdate, snapshot saves.
    // ------------------------------------------------------------------
    const broadcastAll = () => {
        if (!canActInSpace(org.id, space.id)) return
        const api = apiRef.current
        if (!api) return
        const elements = api.getSceneElementsIncludingDeleted()
        for (const el of elements) broadcastVersionsRef.current.set(el.id, el.version)
        send({ t: 'scene', clientId: clientIdRef.current, syncAll: true, elements: elements as unknown[] })
    }

    const scheduleFullSync = () => {
        if (!canActInSpace(org.id, space.id)) return
        if (fullSyncTimerRef.current) return
        fullSyncTimerRef.current = setTimeout(() => {
            fullSyncTimerRef.current = null
            broadcastAll()
        }, FULL_SYNC_MS)
    }

    /**
     * The saver's transport: one serialized snapshot → one propose. Text
     * assets cap at 1MB (contract): snapshots at or below the shared threshold
     * store as TEXT so agents read and draw them through the whiteboard tools
     * (core/spaces/whiteboard.ts); bigger boards fall back to a blob version.
     * One number for every writer (shared/spaces.ts).
     */
    const proposeSnapshot = async (json: string, baseVersion: number): Promise<spaces.ProposeChangeResult> => {
        if (!canActInSpace(org.id, space.id)) throw new Error('Join this space to edit')
        const encoded = new TextEncoder().encode(json)
        let input: spaces.SpacesProposeInput
        if (encoded.length <= spaces.WHITEBOARD_TEXT_SNAPSHOT_MAX_BYTES) {
            input = { assetId: boardId, baseVersion, newContent: json, reason: 'whiteboard' }
        } else {
            const name = boardPath.slice(boardPath.lastIndexOf('/') + 1)
            const uploaded = await invokeSpace('spaces:uploadBlob', {
                orgId: org.id, spaceId: space.id, bytes: bytesToBase64(encoded), name, mime: 'application/json',
            })
            input = { assetId: boardId, baseVersion, blob: uploaded.blob.hash, reason: 'whiteboard' }
        }
        return await invokeSpace('spaces:proposeChange', { orgId: org.id, spaceId: space.id, input })
    }

    /** Fetch the stored snapshot and reconcile it into the open scene (conflict / change-event heal, agent writes included). */
    const pullSnapshot = async () => {
        const saver = saverRef.current
        if (!apiRef.current) return
        try {
            const res = await invokeSpace('spaces:readAsset', { orgId: org.id, spaceId: space.id, assetId: boardId })
            if (saverRef.current !== saver) return // the pane moved on while we fetched
            setReadPath(res.path)
            saver?.noteRemoteVersion(res.version)
            let snapshot: SnapshotJson | null = null
            if (res.blob) {
                const resp = await fetchBlob(blobUrl(org.id, space.id, res.blob.hash))
                if (resp.ok) snapshot = parseSnapshot(await resp.text())
            } else if (res.content.trim()) {
                snapshot = parseSnapshot(res.content)
            }
            if (!snapshot || saverRef.current !== saver) return
            applyRemoteElements(snapshot.elements ?? [])
        } catch {
            // unreachable org — the live channel keeps working; snapshots catch up later
        }
    }

    const onChange = () => {
        const api = apiRef.current
        const saver = saverRef.current
        if (!api || !saver) return
        const elements = api.getSceneElementsIncludingDeleted()
        // The saver accepts only scene versions past the hydrated snapshot's,
        // so the hydration echo and pre-hydration empty scenes gate out here —
        // for the broadcast as well as the save.
        if (!saver.onLocalChange(elements, getSceneVersion(elements))) return
        const changed = elements.filter((el) => (broadcastVersionsRef.current.get(el.id) ?? -1) < el.version)
        if (changed.length > 0) {
            for (const el of changed) broadcastVersionsRef.current.set(el.id, el.version)
            send({ t: 'scene', clientId: clientIdRef.current, syncAll: false, elements: changed as unknown[] })
        }
        scheduleFullSync()
    }

    const onPointerUpdate = (payload: {
        pointer: { x: number; y: number; tool: 'pointer' | 'laser' }
        button: 'down' | 'up'
        pointersMap: Map<number, unknown>
    }) => {
        if (!activeRef.current || payload.pointersMap.size > 1) return
        const now = Date.now()
        if (now - cursorSentAtRef.current < CURSOR_SYNC_MS) return
        cursorSentAtRef.current = now
        send({
            t: 'cursor',
            clientId: clientIdRef.current,
            cursor: {
                x: payload.pointer.x,
                y: payload.pointer.y,
                tool: payload.pointer.tool,
                button: payload.button,
                selectedElementIds: (apiRef.current?.getAppState().selectedElementIds ?? {}) as Record<string, boolean>,
            },
        })
    }

    // ------------------------------------------------------------------
    // Inbound: whiteboard frames from peers, plus durable change events
    // for this asset (another client's save, or an agent drawing through
    // the MCP face — both reconcile into the open scene).
    // ------------------------------------------------------------------
    const applyRemoteElements = (raw: unknown[]) => {
        const api = apiRef.current
        if (!api || raw.length === 0) return
        const restored = restoreElements(raw as Parameters<typeof restoreElements>[0], null) as unknown as RemoteExcalidrawElement[]
        const reconciled = reconcileElements(api.getSceneElementsIncludingDeleted(), restored, api.getAppState())
        // Adopt before updateScene: the onChange it fires must not read as a
        // local edit (idle viewers never write).
        saverRef.current?.onRemoteApplied(reconciled, getSceneVersion(reconciled))
        api.updateScene({ elements: reconciled, captureUpdate: CaptureUpdateAction.NEVER })
    }

    const pushCollaborators = () => {
        const map = new Map<SocketId, Collaborator>()
        for (const [cid, entry] of collaboratorsRef.current) map.set(cid as SocketId, entry.collab)
        apiRef.current?.updateScene({ collaborators: map })
        setLiveCollabs([...map.values()])
    }

    /** Any frame from a peer proves the pane is open — keep their entry alive. */
    const touchCollaborator = (clientId: string, memberId: string): Collaborator => {
        const existing = collaboratorsRef.current.get(clientId)
        const collab: Collaborator = existing?.collab ?? {
            id: memberId,
            socketId: clientId as SocketId,
            username: memberNamesRef.current.get(memberId) ?? memberId,
        }
        collaboratorsRef.current.set(clientId, { collab, lastSeen: Date.now() })
        return collab
    }

    const handlePayload = (memberId: string, payload: spaces.SpacesWhiteboardPayload) => {
        switch (payload.t) {
            case 'scene': {
                touchCollaborator(payload.clientId, memberId)
                pushCollaborators()
                applyRemoteElements(payload.elements)
                break
            }
            case 'scene_request': {
                touchCollaborator(payload.clientId, memberId)
                pushCollaborators()
                broadcastAll()
                break
            }
            case 'cursor': {
                const prev = touchCollaborator(payload.clientId, memberId)
                collaboratorsRef.current.set(payload.clientId, {
                    lastSeen: Date.now(),
                    collab: {
                        ...prev,
                        username: memberNamesRef.current.get(memberId) ?? memberId,
                        pointer: { x: payload.cursor.x, y: payload.cursor.y, tool: payload.cursor.tool },
                        button: payload.cursor.button,
                        selectedElementIds: payload.cursor.selectedElementIds as Collaborator['selectedElementIds'],
                    },
                })
                pushCollaborators()
                break
            }
            case 'idle': {
                if (payload.state === 'away') {
                    collaboratorsRef.current.delete(payload.clientId)
                } else {
                    const prev = touchCollaborator(payload.clientId, memberId)
                    collaboratorsRef.current.set(payload.clientId, {
                        lastSeen: Date.now(),
                        collab: { ...prev, userState: payload.state === 'idle' ? ('idle' as Collaborator['userState']) : ('active' as Collaborator['userState']) },
                    })
                }
                pushCollaborators()
                break
            }
        }
    }

    useSpaceLive(member || active ? org.id : null, member || active ? space.id : null, (frame) => {
        if (frame.kind === 'subscribed') { void pullSnapshot(); return }
        if (frame.kind === 'whiteboard') {
            if (frame.boardId !== boardId) return
            const payload = frame.payload as spaces.SpacesWhiteboardPayload | undefined
            if (!payload || typeof payload !== 'object' || payload.clientId === clientIdRef.current) return
            handlePayload(frame.memberId, payload)
        } else if (frame.kind === 'event' && frame.event.type === 'change') {
            const cs = frame.event.changeSet
            const saver = saverRef.current
            if (cs.assetId !== boardId) return
            // A rename is a display change: the chip follows the new path.
            if (cs.op === 'move') { setReadPath(cs.assetPath); return }
            if (cs.op || saver && cs.resultVersion <= saver.baseVersion) return
            // A snapshot we didn't write (another client, another window, or an
            // agent via the MCP face) — pull and reconcile it into the scene.
            void pullSnapshot()
        }
    })

    // ------------------------------------------------------------------
    // Session lifecycle: join once the scene is up, heartbeat + sweep
    // while open, leave (and flush the last edits) on the way out.
    // ------------------------------------------------------------------
    const onApiReady = (api: ExcalidrawImperativeAPI) => {
        // Excalidraw calls this from its constructor, BEFORE initialData
        // hydrates — the scene behind this API is still empty, so nothing here
        // may read it. The saver was seeded from the loaded snapshot instead.
        apiRef.current = api
        // Ask whoever is already drawing for the scene state newer than our snapshot.
        send({ t: 'scene_request', clientId: clientIdRef.current })
        send({ t: 'idle', clientId: clientIdRef.current, state: activeRef.current ? 'active' : 'idle' })
    }

    // Excalidraw hands its API over from its constructor, during this render; the effect runs after.
    const onApiRef = useRef(onApi)
    useEffect(() => { onApiRef.current = onApi })
    useEffect(() => {
        if (load.phase !== 'ready' || !apiRef.current) return
        onApiRef.current?.(apiRef.current)
        return () => onApiRef.current?.(null)
    }, [load.phase])

    useEffect(() => {
        if (load.phase !== 'ready') return
        let tick = 0
        const timer = setInterval(() => {
            tick += 1
            // TTL sweep: drop collaborators whose heartbeats stopped (closed pane, dead app).
            const now = Date.now()
            let changed = false
            for (const [cid, entry] of collaboratorsRef.current) {
                if (now - entry.lastSeen > COLLABORATOR_TTL_MS) {
                    collaboratorsRef.current.delete(cid)
                    changed = true
                }
            }
            if (changed) pushCollaborators()
            if (tick % Math.max(1, Math.round(HEARTBEAT_MS / 10_000)) === 0) {
                send({ t: 'idle', clientId: clientIdRef.current, state: activeRef.current ? 'active' : 'idle' })
            }
        }, 10_000)
        return () => clearInterval(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load.phase])

    // ------------------------------------------------------------------

    if (load.phase === 'loading') {
        return (
            <LoadingState align="center" label="Opening board…" className="flex-1 justify-center" />
        )
    }

    if (load.phase === 'error') {
        return (
            <div className="flex-1 flex items-center justify-center p-8 text-center">
                <div className="max-w-xs text-base text-muted-foreground">
                    <p>Could not open this board: {load.message}</p>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setRetryTick((t) => t + 1)}
                        className="mt-3"
                    >
                        Try again
                    </Button>
                </div>
            </div>
        )
    }

    return (
        <div className="flex-1 min-w-0 min-h-0">
            <Excalidraw
                excalidrawAPI={onApiReady}
                initialData={{
                    elements: load.elements,
                    scrollToContent: true,
                    // New elements default to the crisp, modern look: clean
                    // sans text and architect-straight strokes. Only defaults —
                    // the hand-drawn font and sketchy style stay in the picker.
                    appState: {
                        currentItemFontFamily: FONT_FAMILY.Nunito,
                        currentItemRoughness: 0,
                    },
                }}
                viewModeEnabled={!writable}
                onChange={writable ? onChange : undefined}
                onPointerUpdate={writable ? onPointerUpdate : undefined}
                theme={resolvedTheme}
                isCollaborating
                autoFocus
                UIOptions={{
                    // No images on boards (v1): this one flag disables the toolbar
                    // button, paste of image files, AND drag-drop inside Excalidraw.
                    tools: { image: false },
                    // ⌘O would replace the shared scene with a local file and ⌘S
                    // implies manual saving — the space owns persistence. Theme
                    // follows the app, so the editor's own toggle is off too.
                    canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false },
                }}
                // The top-right slot (Library button hidden in whiteboard.css):
                // the board's name chip — which board this is, and the quick
                // switcher — then live collaborator avatars, same hue as each
                // person's cursor.
                renderTopRightUI={() => (
                    <div className="flex items-center gap-2">
                        <IconButton
                            label="Copy board link"
                            tooltip="Copy board link"
                            variant="overlay"
                            size="xl"
                            onClick={() => void copySpacesLink(spaces.assetUrl(org.address, space.id, boardId))}
                        >
                            <LinkIcon className="size-4" />
                        </IconButton>
                        <IconButton
                            label="Close board"
                            tooltip="Close the board"
                            variant="overlay"
                            size="xl"
                            onClick={onClose}
                        >
                            <X className="size-4" />
                        </IconButton>
                        <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
                            <PopoverTrigger asChild>
                                <Button
                                    variant="outline"
                                    size="lg"
                                    tooltip="Switch board"
                                >
                                    <PenTool className="size-3.5 text-muted-foreground" />
                                    <span className="max-w-40 truncate">{spaces.whiteboardDisplayName(boardPath)}</span>
                                    <ChevronDown className="size-3 text-muted-foreground" />
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent align="end" sideOffset={6} className="w-60 p-1">
                                <div className="max-h-64 overflow-y-auto">
                                    {allBoards.map((b) => (
                                        <RowButton
                                            key={b.id}
                                            selected={b.id === boardId}
                                            onClick={() => {
                                                setSwitcherOpen(false)
                                                if (b.id !== boardId) onSelectBoard(b.id)
                                            }}
                                            className={cn('flex h-8 items-center gap-2 px-2 text-sm text-foreground', b.id === boardId && 'font-medium')}
                                        >
                                            <span className="flex-1 truncate">{spaces.whiteboardDisplayName(b.path)}</span>
                                            {b.id === boardId && <Check className="size-3.5 shrink-0 text-muted-foreground" />}
                                        </RowButton>
                                    ))}
                                </div>
                                <div className="mt-1 border-t border-border pt-1">
                                    <Input
                                        variant="inline"
                                        size="md"
                                        disabled={!writable}
                                        placeholder="New board…"
                                        className="text-sm"
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') submitNewBoard(e.currentTarget.value)
                                        }}
                                    />
                                </div>
                            </PopoverContent>
                        </Popover>
                        {/* A face per member in its avatar's identity colour (2026-12-07, "consistent-ui"
                            in rowboat; was a hue per client). Excalidraw colours the cursors itself. */}
                        {liveCollabs.length > 0 && (
                            <div className="flex items-center -space-x-1.5 px-0.5">
                                {liveCollabs.slice(0, 5).map((c) => (
                                    <div
                                        key={String(c.socketId)}
                                        title={c.username ?? undefined}
                                        className={cn('flex size-[1.6rem] items-center justify-center rounded-full text-xs font-semibold ring-2 ring-background', avatarColorClass(c.id ?? String(c.socketId)))}
                                        style={{ opacity: c.userState === 'idle' ? 0.55 : 1 }}
                                    >
                                        {initials(c.username)}
                                    </div>
                                ))}
                                {/* Exception (kit/badge): a face pile's overflow, drawn as one of its avatars. */}
                                {liveCollabs.length > 5 && (
                                    <div className="flex size-[1.6rem] items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground ring-2 ring-background">
                                        +{liveCollabs.length - 5}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
            >
                {/* Our menu, not the stock one: the default carries Excalidraw's
                    socials/help links — this is Rowboat's canvas, so only the
                    canvas actions stay. Theme follows the app; save is automatic. */}
                <MainMenu>
                    <MainMenu.DefaultItems.SaveAsImage />
                    {writable && <MainMenu.DefaultItems.ClearCanvas />}
                    {writable && <MainMenu.DefaultItems.ChangeCanvasBackground />}
                </MainMenu>
                {/* Our empty state, not the stock one (Excalidraw wordmark + data
                    pitch): what this surface is, in the app's voice. */}
                <WelcomeScreen>
                    <WelcomeScreen.Center>
                        <WelcomeScreen.Center.Logo>
                            <PenTool className="size-9 text-muted-foreground" />
                        </WelcomeScreen.Center.Logo>
                        <WelcomeScreen.Center.Heading>
                            Draw together — everyone in this space sees it live.
                        </WelcomeScreen.Center.Heading>
                    </WelcomeScreen.Center>
                </WelcomeScreen>
            </Excalidraw>
        </div>
    )
}
