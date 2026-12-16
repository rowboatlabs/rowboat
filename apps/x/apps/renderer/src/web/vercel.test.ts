import { describe, expect, it } from 'vitest'
import raw from '../../vercel.json?raw'

// What the deployment must allow for web huddles (2026-12-01), and no more.
const config = JSON.parse(raw) as {
    rewrites: Array<{ source: string; destination: string; has?: Array<{ type: string; value: string }> }>
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>
}
const header = (key: string) => config.headers[0]!.headers.find((h) => h.key === key)!.value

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
    it("frames only the PDFs the page made and a space app's own pages, never another remote page", () => {
        // pdf-file-viewer.tsx draws a space PDF from a blob: URL it made (2026-12-10).
        // A space app is framed from Harbor's app-frames route and nowhere else (2026-12-15):
        // this is also what stops an app from navigating away with what it was shown.
        expect(header('Content-Security-Policy')).toContain('frame-src blob: https://*.x.rowboatlabs.com/v1/app-frames/;')
        expect(header('Content-Security-Policy')).toContain("object-src 'none';")
    })
})
