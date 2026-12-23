import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MessageTime } from './message-time'
import { formatFullTimestamp } from '@/lib/spaces-presentation'

afterEach(cleanup)

const at = '2026-12-21T16:47:00Z'

// 2026-12-22, plans/timestamp-accessible-tooltips.md.
describe('MessageTime', () => {
    it('is a <time> whose accessible text is the full date, with no native title', () => {
        const { container } = render(<MessageTime at={at} focusable>16:47</MessageTime>)
        const time = container.querySelector('time')!
        expect(time.getAttribute('datetime')).toBe(at)
        expect(time.hasAttribute('title')).toBe(false)
        expect(time.querySelector('.sr-only')!.textContent).toBe(formatFullTimestamp(at))
        expect(time.querySelector('[aria-hidden="true"]')!.textContent).toBe('16:47')
    })

    it('is a tab stop when it is the row\'s main time, and opens the tooltip on focus', async () => {
        const { container } = render(<MessageTime at={at} focusable>16:47</MessageTime>)
        const time = container.querySelector('time')!
        expect(time.tabIndex).toBe(0)
        fireEvent.focus(time)
        expect((await screen.findAllByText(formatFullTimestamp(at))).length).toBeGreaterThan(1)
    })

    it('stays out of the tab order as a secondary time, and reads its prefix', () => {
        const { container } = render(<MessageTime at={at} prefix="Edited">(edited)</MessageTime>)
        const time = container.querySelector('time')!
        expect(time.hasAttribute('tabindex')).toBe(false)
        expect(time.querySelector('.sr-only')!.textContent).toBe(`Edited ${formatFullTimestamp(at)}`)
    })
})
