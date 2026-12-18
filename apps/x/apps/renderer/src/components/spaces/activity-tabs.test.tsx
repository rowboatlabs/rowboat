import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityTabs } from './activity-tabs'

vi.mock('@/lib/spaces-my-threads', () => ({ useMyThreads: () => ({ threads: [{}, {}, {}] }), unreadThreadCount: () => 2 }))
vi.mock('@/lib/spaces-read-state', () => ({ useReadStateVersion: () => 0 }))

afterEach(cleanup)

describe('the Activity page’s tabs (2026-12-18)', () => {
    it('are What’s new and All threads, the second with your unread threads', () => {
        render(<ActivityTabs orgId="org" value="activity" onChange={vi.fn()} />)
        expect(screen.getByRole('tab', { name: 'What’s new' })).toHaveAttribute('aria-selected', 'true')
        expect(screen.getByRole('tab', { name: /^All threads\s*2$/ })).toHaveAttribute('aria-selected', 'false')
    })
})
