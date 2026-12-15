import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const media = (name: string) => ({ url: `https://static.klipy.com/ii/a/${name}`, width: 200, height: 100 })
const gif = (slug: string) => ({ slug, title: `GIF ${slug}`, type: 'gif', file: { hd: { webp: media(`${slug}-hd.webp`) }, sm: { webp: media(`${slug}-sm.webp`) } } })
const page = (...slugs: string[]) => new Response(JSON.stringify({ result: true, data: { data: slugs.map(gif), current_page: 1, has_next: false } }))

type Picker = Awaited<ReturnType<typeof load>>['GifPickerPopover']
/** The composer's part: something that opens the picker, here a plain button. */
function Harness({ Picker, onPick }: { Picker: Picker; onPick: Parameters<Picker>[0]['onPick'] }) {
    const [open, setOpen] = useState(false)
    return <Picker open={open} onOpenChange={setOpen} onPick={onPick}><button onClick={() => setOpen(true)}>GIF</button></Picker>
}

async function load() {
    vi.stubEnv('VITE_KLIPY_API_KEY', 'test-key')
    vi.resetModules()
    return import('./gif-picker')
}

afterEach(() => {
    cleanup()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
})

describe('GifPickerPopover', () => {
    it('opens on trending, searches KLIPY, and hands back the pick after reporting the share', async () => {
        const fetch = vi.fn(async (url: string) => (url.includes('/share/') ? new Response('{}') : url.includes('/search') ? page('cat') : page('hi', 'wave')))
        vi.stubGlobal('fetch', fetch)
        const { GifPickerPopover, gifsEnabled } = await load()
        expect(gifsEnabled).toBe(true)
        const onPick = vi.fn()
        render(<Harness Picker={GifPickerPopover} onPick={onPick} />)
        fireEvent.click(screen.getByText('GIF'))

        const field = screen.getByPlaceholderText('Search KLIPY')
        await screen.findByLabelText('Send GIF hi')
        expect(screen.getAllByRole('button', { name: /^Send / }).map((b) => b.getAttribute('aria-label'))).toEqual(['Send GIF hi', 'Send GIF wave'])
        expect(String(fetch.mock.calls[0]![0])).toContain('/api/v1/test-key/gifs/trending')

        fireEvent.change(field, { target: { value: 'cat' } })
        fireEvent.click(await screen.findByLabelText('Send GIF cat', {}, { timeout: 2000 }))
        expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ slug: 'cat', post: expect.objectContaining({ url: 'https://static.klipy.com/ii/a/cat-hd.webp' }) }))
        await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith('/gifs/share/cat'))).toBe(true))
        const share = fetch.mock.calls.find(([u]) => String(u).endsWith('/gifs/share/cat'))! as unknown as [string, RequestInit]
        expect(JSON.parse(String(share[1].body))).toMatchObject({ q: 'cat' })
    })

    it('says so when KLIPY cannot be reached', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
        const { GifPickerPopover } = await load()
        render(<Harness Picker={GifPickerPopover} onPick={() => {}} />)
        await act(async () => { fireEvent.click(screen.getByText('GIF')) })
        expect(await screen.findByText("Couldn't reach KLIPY.")).toBeTruthy()
    })

    it('is off without a key', async () => {
        vi.stubEnv('VITE_KLIPY_API_KEY', '')
        vi.resetModules()
        expect((await import('./gif-picker')).gifsEnabled).toBe(false)
    })
})
