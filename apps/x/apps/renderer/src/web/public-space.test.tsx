import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APEX_HOST } from './config'

// The page a stranger opens (public-space.tsx), over a stubbed Harbor.
const account = vi.hoisted(() => ({ signedIn: false, beginSignIn: vi.fn(async (returnTo: string): Promise<void> => void returnTo) }))
vi.mock('./account', () => ({ hasSession: () => account.signedIn, beginSignIn: account.beginSignIn }))
vi.mock('./session', () => ({ harborSession: { session: 'cookie', ensure: async () => {} } }))
vi.mock('@/components/spaces/huddle-orb', () => ({ OrbFace: () => null }))

import { PublicSpacePage } from './public-space'

const BASE = `https://acme.${APEX_HOST}`
const PATH = `/public/acme.${APEX_HOST}/01MAPF0BHDFVT5YB0EEZNC8WGH`
const M1 = '01MAPF0D1E058TCJWEK7FHBFY1'
const M2 = '01MAPF0D31HNSF8WEEVC0M7BB0'
const access = { read: true, post: true, agents: true }
const message = (id: string, more: object = {}) => ({ id, author: { name: 'Ram', kind: 'human' }, body: `body ${id === M1 ? 'm1' : 'm2'}`, postedAt: '2026-12-25T10:00:00.000Z', offset: 1, replyCount: 0, reactions: [], ...more })
let answers: Record<string, (init?: RequestInit) => [number, unknown]>
const calls: { url: string; init?: RequestInit }[] = []

beforeEach(() => {
    Element.prototype.scrollTo ??= () => {}
    account.signedIn = false
    account.beginSignIn.mockClear()
    calls.length = 0
    sessionStorage.clear()
    window.history.replaceState(null, '', PATH)
    answers = { '/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH': () => [200, { space: { id: '01MAPF0BHDFVT5YB0EEZNC8WGH', name: 'showcase', orgName: 'Acme', access, agentName: 'Scout' }, messages: [message(M1)], hasMore: false }] }
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        calls.push({ url, ...(init ? { init } : {}) })
        const [status, body] = answers[url.replace(BASE, '')]?.(init) ?? [404, { code: 'not_found', message: 'no', retryable: false }]
        return new Response(JSON.stringify(body), { status })
    })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a public space', () => {
    it('reads with no credential, and offers an org of your own', async () => {
        render(<PublicSpacePage />)
        await screen.findByText('body m1')
        expect(calls[0]!.init?.credentials).toBeUndefined()
        expect(screen.getByRole('link', { name: 'Create your own org' }).getAttribute('href')).toBe('/')
    })

    it('says so when it isn’t public, and calls nowhere for another host', async () => {
        answers = {}
        render(<PublicSpacePage />)
        await screen.findByText('This space isn’t public')
        cleanup()
        calls.length = 0
        window.history.replaceState(null, '', '/public/evil.example/01MAPF0BHDFVT5YB0EEZNC8WGH')
        render(<PublicSpacePage />)
        await screen.findByText('This link doesn’t open a public space')
        expect(calls).toEqual([])
    })

    it('has no box to write in unless visitors can post, and no agent unless they can ask it', async () => {
        const answer = (a: typeof access) => () => [200, { space: { id: '01MAPF0BHDFVT5YB0EEZNC8WGH', name: 'showcase', orgName: 'Acme', access: a }, messages: [message(M1)], hasMore: false }] as [number, unknown]
        answers['/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH'] = answer({ read: true, post: false, agents: false })
        render(<PublicSpacePage />)
        await screen.findByText('body m1')
        expect(screen.queryByRole('textbox')).toBeNull()
        cleanup()
        answers['/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH'] = answer({ read: true, post: true, agents: false })
        render(<PublicSpacePage />)
        await screen.findByRole('textbox')
        expect(screen.queryByRole('switch')).toBeNull()
    })

    it('loads no picture from anywhere but the space', async () => {
        answers['/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH'] = () => [200, { space: { id: '01MAPF0BHDFVT5YB0EEZNC8WGH', name: 'showcase', orgName: 'Acme', access }, messages: [message(M1, { body: '![mine](/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH/blobs/abc?name=a.png)\n\n![track](https://evil.example/p.gif)' })], hasMore: false }]
        const { container } = render(<PublicSpacePage />)
        await waitFor(() => expect(container.querySelector('article img')).not.toBeNull())
        expect([...container.querySelectorAll('article img')].map((i) => i.getAttribute('src'))).toEqual([`${BASE}/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH/blobs/abc?name=a.png`])
        expect(screen.getByRole('link', { name: 'track' }).getAttribute('rel')).toContain('noreferrer')
    })

    it('signs in to post and keeps what was written', async () => {
        render(<PublicSpacePage />)
        fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'hello there' } })
        fireEvent.click(screen.getByRole('button', { name: 'Sign in to post' }))
        await waitFor(() => expect(account.beginSignIn).toHaveBeenCalledWith(PATH))
        cleanup()
        account.signedIn = true
        render(<PublicSpacePage />)
        expect((await screen.findByRole<HTMLTextAreaElement>('textbox')).value).toBe('hello there')
    })

    it('asks the agent, and waits for it in the thread; says why when it can’t', async () => {
        account.signedIn = true
        let refusal: string | undefined = 'Scout has answered all the visitors it can today.'
        answers['/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH/messages'] = () => [200, { message: message(M2), ...(refusal ? { agentRefusal: refusal } : {}) }]
        answers['/v1/public/spaces/01MAPF0BHDFVT5YB0EEZNC8WGH/threads/' + M2] = () => [200, { space: { id: '01MAPF0BHDFVT5YB0EEZNC8WGH', name: 'showcase', orgName: 'Acme', access, agentName: 'Scout' }, root: message(M2), messages: [], hasMore: false }]
        render(<PublicSpacePage />)
        const ask = async () => {
            fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'when?' } })
            fireEvent.click(screen.getByRole('button', { name: 'Post' }))
        }
        fireEvent.click(await screen.findByRole('switch'))
        await ask()
        await screen.findByText(refusal)
        expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/messages'))!.init!.body))).toEqual({ body: 'when?', askAgent: true })
        refusal = undefined
        await ask()
        await screen.findByText('No replies yet')
        expect(window.location.pathname).toBe(`${PATH}/t/${M2}`)
    })
})
