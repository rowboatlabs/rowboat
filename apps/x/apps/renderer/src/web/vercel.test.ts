import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import raw from '../../vercel.json?raw'
import frame from '../components/spaces/apps/app-frame.html?raw'
import { APP_FRAME_CSP, APP_FRAME_SANDBOX, APP_FRAME_URL } from '../components/spaces/apps/app-frame-policy'

// What the deployment must allow for web huddles (2026-12-01), and no more.
const config = JSON.parse(raw) as {
    rewrites: Array<{ source: string; destination: string; has?: Array<{ type: string; value: string }> }>
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>
}
// The page's own headers: every path but the frame a server app runs in, which has its own (below).
const PAGE = '/((?!app-frame\\.html).*)'
const headersFor = (source: string) => config.headers.find((entry) => entry.source === source)!.headers
const header = (key: string, source = PAGE) => headersFor(source).find((h) => h.key === key)!.value

describe('vercel.json', () => {
    it('passes on only the paths a huddle needs, each domain to its own API', () => {
        const passed = config.rewrites.filter((r) => r.source.startsWith('/_rowboat'))
        expect(passed).toHaveLength(10)
        for (const r of passed) {
            const api = r.has![0]!.value === 'spaces.rowboatlabs.com' ? 'https://api.x.rowboatlabs.com' : 'https://api.staging.x.rowboatlabs.com'
            expect(r.has).toEqual([{ type: 'host', value: expect.stringMatching(/^(staging\.)?spaces\.rowboatlabs\.com$/) }])
            expect(r.destination).toBe(api + r.source.replace('/_rowboat', ''))
        }
        // The page's own catch-all stays last, or it would take them.
        expect(config.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/web.html' })
    })
    it('lets the page itself listen, and play what it made', () => {
        expect(header('Permissions-Policy')).toContain('microphone=(self)')
        expect(header('Content-Security-Policy')).toContain("media-src 'self' blob: data: https:;")
        expect(header('Content-Security-Policy')).toContain("script-src 'self';")
    })
    it('frames only what the page made and its own app frame, never a remote page', () => {
        // pdf-file-viewer.tsx draws a space PDF from a blob: URL it made (2026-12-10); a server app runs in
        // /app-frame.html (2026-12-26). The same line is what keeps an app from sending its frame anywhere else.
        expect(header('Content-Security-Policy')).toContain("frame-src blob: 'self';")
        expect(header('Content-Security-Policy')).toContain("object-src 'none';")
    })

    // The frame a server app runs in (harbor spec §8 Server apps, 2026-12-26).
    describe('/app-frame.html', () => {
        const csp = header('Content-Security-Policy', '/app-frame.html')
        it('has its own policy, and the page\'s policy leaves it alone', () => {
            // Two policies on one response intersect: the page's `script-src 'self'` would stop every app.
            expect(new RegExp(`^${PAGE}$`).test('/app-frame.html')).toBe(false)
            expect(new RegExp(`^${PAGE}$`).test('/acme/s/01ABC')).toBe(true)
            expect(new RegExp(`^${PAGE}$`).test('/')).toBe(true)
        })
        it('is the policy the client builds with, plus who may frame it', () => {
            expect(csp).toBe(`${APP_FRAME_CSP}; frame-ancestors 'self'`)
        })
        it('keeps the app without an origin and without a network', () => {
            const sandbox = csp.split(';')[0]!
            expect(sandbox).toMatch(/^sandbox /)
            expect(sandbox).not.toContain('allow-same-origin')
            expect(sandbox).not.toContain('allow-popups')
            expect(sandbox).not.toContain('allow-top-navigation')
            expect(csp).toContain("default-src 'none'")
            expect(csp).not.toMatch(/https?:|\*|connect-src/)
        })
        it('is what the desktop sends too', () => {
            const main = readFileSync(resolve(import.meta.dirname, '../../../main/src/main.ts'), 'utf8')
            expect(main).toContain(`const APP_FRAME_CSP = "${APP_FRAME_CSP}";`)
            expect(main).toContain(`const APP_FRAME_PATH = "${APP_FRAME_URL}";`)
        })
        it('says in the page what the header says, for hosts that send no header', () => {
            const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(frame)![1]!
            expect(APP_FRAME_CSP.endsWith(meta)).toBe(true)
            expect(APP_FRAME_CSP.slice(0, -meta.length)).toBe(`sandbox ${APP_FRAME_SANDBOX}; `)
        })
    })
})
