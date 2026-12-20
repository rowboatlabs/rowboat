import { describe, expect, it } from 'vitest'
import type { RailSelection } from '@/lib/spaces-selection'
import { parseRoute, routePath } from './routes'

describe('web routes', () => {
    const rails: RailSelection[] = [
        { kind: 'general' },
        { kind: 'settings' },
        { kind: 'discussions' },
        { kind: 'discussions', rootMessageId: 'thread/with spaces' },
        { kind: 'files' },
        { kind: 'files', folder: 'plans' },
        { kind: 'files', folder: 'plans/qa notes/v2' },
        { kind: 'graph' },
        { kind: 'calendar' },
        { kind: 'calendar', entryId: '01ARZ3NDEKTSV4RRFFQ69G5FAY' },
        { kind: 'tasks' },
        { kind: 'tasks', taskId: '01ARZ3NDEKTSV4RRFFQ69G5FAZ' },
        { kind: 'thread', rootMessageId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' },
        { kind: 'thread', rootMessageId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', focus: true },
        { kind: 'file', assetId: '01ARZ3NDEKTSV4RRFFQ69G5FAW' },
        { kind: 'file', assetId: '01ARZ3NDEKTSV4RRFFQ69G5FAW', inFiles: true },
        { kind: 'whiteboard', assetId: '01ARZ3NDEKTSV4RRFFQ69G5FAX' },
    ]

    it('round-trips every rail inside a space', () => {
        for (const rail of rails) {
            const path = routePath('acme', { spaceId: 'S1', rail })
            expect(parseRoute(path)).toEqual({ orgKey: 'acme', spaceId: 'S1', rail })
        }
    })

    it('puts a Files folder in the path, one segment per level (2026-12-17)', () => {
        expect(routePath('acme', { spaceId: 'S1', rail: { kind: 'files', folder: 'qa/code-block-copy' } })).toBe('/acme/s/S1/files/qa/code-block-copy')
        expect(parseRoute('/acme/s/S1/files/qa/code%20block')).toEqual({ orgKey: 'acme', spaceId: 'S1', rail: { kind: 'files', folder: 'qa/code block' } })
    })

    it('uses the shapes of Harbor’s own links under the org', () => {
        expect(routePath('acme', { spaceId: 'S1' })).toBe('/acme/s/S1')
        expect(routePath('acme', { spaceId: 'S1', rail: { kind: 'file', assetId: 'A1' } })).toBe('/acme/s/S1/a/A1')
    })

    it('names org-level surfaces and the org alone', () => {
        expect(routePath('acme', { view: 'activity' })).toBe('/acme/activity')
        expect(parseRoute('/acme/browse')).toEqual({ orgKey: 'acme', view: 'browse', rail: { kind: 'general' } })
        // The Activity page's Calendar tab (2026-12-19).
        expect(routePath('acme', { view: 'calendar' })).toBe('/acme/calendar')
        expect(parseRoute('/acme/calendar')).toEqual({ orgKey: 'acme', view: 'calendar', rail: { kind: 'general' } })
        // The org chart (2026-12-01).
        expect(routePath('acme', { view: 'chart' })).toBe('/acme/chart')
        expect(parseRoute('/acme/chart')).toEqual({ orgKey: 'acme', view: 'chart', rail: { kind: 'general' } })
        expect(parseRoute('/acme')).toEqual({ orgKey: 'acme', rail: { kind: 'general' } })
        expect(parseRoute('/')).toEqual({ rail: { kind: 'general' } })
    })

    it('has no address for a previewed attachment: it lands on the space', () => {
        expect(routePath('acme', { spaceId: 'S1', rail: { kind: 'attachment', src: 'app://space-blob/o/s/h' } })).toBe('/acme/s/S1')
    })

    it('reads an unknown tail as the stream, never as a selection', () => {
        expect(parseRoute('/acme/s/S1/nope/x')).toEqual({ orgKey: 'acme', spaceId: 'S1', rail: { kind: 'general' } })
        expect(parseRoute('/acme/s/S1/t')).toEqual({ orgKey: 'acme', spaceId: 'S1', rail: { kind: 'general' } })
    })

    it('escapes an org address that is not a slug', () => {
        const path = routePath('chat.example.com:8443', { spaceId: 'S1' })
        expect(parseRoute(path).orgKey).toBe('chat.example.com:8443')
    })
})
