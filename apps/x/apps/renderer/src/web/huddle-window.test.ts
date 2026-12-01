import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HuddleWindowPayload } from '@x/shared/dist/huddle.js'
import { HUDDLE_PATH, huddlePayload, openHuddleWindow, openInTab, serveHuddleWindow } from './huddle-window'

// Two pages of one site, in one test: a channel that delivers to every other
// instance of its name, as the browser's does.
class Channel {
    static all = new Set<Channel>()
    onmessage: ((e: { data: unknown }) => void) | null = null
    name: string
    constructor(name: string) {
        this.name = name
        Channel.all.add(this)
    }
    postMessage(data: unknown) { for (const c of [...Channel.all]) if (c !== this && c.name === this.name) queueMicrotask(() => c.onmessage?.({ data })) }
    close() { Channel.all.delete(this) }
}

const payload = { orgId: 'O', selfMemberId: 'G', spaceId: 'S', spaceName: 'general', agents: [{ id: 'A', name: 'Atlas', briefing: 'x' }] } as HuddleWindowPayload
const place = { orgId: 'O', spaceId: 'S', rootMessageId: 'R' }
let opened: { location: { pathname: string; replace: ReturnType<typeof vi.fn> }; focus: ReturnType<typeof vi.fn> } | null
let stops: Array<() => void> = []

beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', Channel)
    opened = { location: { pathname: 'blank', replace: vi.fn() }, focus: vi.fn() }
    vi.spyOn(window, 'open').mockImplementation(() => opened as unknown as Window)
    vi.spyOn(window, 'focus').mockImplementation(() => {})
})
afterEach(() => {
    stops.forEach((s) => s())
    stops = []
    Channel.all.clear()
    window.location.hash = ''
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const start = (open = vi.fn()) => {
    stops.push(serveHuddleWindow(open))
    openHuddleWindow(payload)
    const address = opened!.location.replace.mock.calls[0]![0] as string
    expect(address.startsWith(`${HUDDLE_PATH}#`)).toBe(true)
    window.location.hash = address.split('#')[1]!
    return open
}

describe('a huddle’s window on the web', () => {
    it('is handed what it starts from by the tab that opened it', async () => {
        start()
        expect(await huddlePayload()).toEqual(payload)
    })

    it('opens its threads in that tab', async () => {
        const open = start()
        expect(await openInTab(place)).toBe(true)
        expect(open).toHaveBeenCalledWith(place)
        expect(open).toHaveBeenCalledTimes(1)
    })

    it('comes forward when it is already open, with its call left alone', () => {
        opened!.location.pathname = HUDDLE_PATH
        openHuddleWindow(payload)
        expect(opened!.focus).toHaveBeenCalled()
        expect(opened!.location.replace).not.toHaveBeenCalled()
        expect(vi.mocked(window.open).mock.calls[0]![0]).toBe('')
    })

    it('says so when the browser blocks it', () => {
        opened = null
        expect(openHuddleWindow(payload)).toBe(false)
    })

    it('has nothing to start from, and no tab, once that tab is gone', async () => {
        vi.useFakeTimers()
        start()
        stops.forEach((s) => s())
        const started = huddlePayload()
        const asked = openInTab(place)
        await vi.advanceTimersByTimeAsync(4000)
        expect(await started).toBeNull()
        expect(await asked).toBe(false)
    })

    it('is not answered with another huddle’s', async () => {
        vi.useFakeTimers()
        start()
        window.location.hash = 'another'
        const started = huddlePayload()
        await vi.advanceTimersByTimeAsync(4000)
        expect(await started).toBeNull()
    })
})
