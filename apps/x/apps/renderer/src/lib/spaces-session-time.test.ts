import { describe, expect, it } from 'vitest'
import { sessionAgo } from './spaces-session-time'

const now = new Date('2026-12-24T12:00:00Z').getTime()
const ago = (ms: number) => new Date(now - ms).toISOString()

describe('sessionAgo', () => {
    it('reads like a mail list', () => {
        expect(sessionAgo(ago(20_000), now)).toBe('now')
        expect(sessionAgo(ago(2 * 60_000), now)).toBe('2m')
        expect(sessionAgo(ago(3 * 3_600_000), now)).toBe('3h')
        expect(sessionAgo(ago(2 * 86_400_000), now)).toBe('2d')
        expect(sessionAgo(ago(10 * 86_400_000), now)).toMatch(/Dec 14|14 Dec/)
        expect(sessionAgo('2025-06-01T00:00:00Z', now)).toMatch(/2025/)
        expect(sessionAgo('nonsense', now)).toBe('')
    })
})
