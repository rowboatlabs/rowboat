import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { joinFrontmatter, splitFrontmatter } from '@/lib/frontmatter'
import { FrontmatterProperties } from './frontmatter-properties'

afterEach(cleanup)

describe('editing a note property', () => {
  it.each([
    ['hyphenated scalar', 'order-id: "0007"'],
    ['scalar with a leading hyphen', '-order: "0007"'],
    ['underscore scalar', 'order_id: "0007"'],
    ['hyphenated list', 'other_ids:\n  - "0008"\norder-ids:\n  - "0007"'],
    ['list with a trailing hyphen', 'other_ids:\n  - "0008"\norder-:\n  - "0007"'],
  ])('keeps an unrelated %s property', (_kind, properties) => {
    const body = '# إيصال Receipt 0007\n\nLeave this note body intact.'
    const note = `---\nstatus: open\n${properties}\n---\n${body}`
    const { raw } = splitFrontmatter(note)
    const onRawChange = vi.fn()
    render(<FrontmatterProperties raw={raw} onRawChange={onRawChange} />)

    fireEvent.click(screen.getByRole('button', { name: /^Properties/ }))
    const status = screen.getByDisplayValue('open')
    fireEvent.change(status, { target: { value: 'closed' } })
    fireEvent.blur(status)

    expect(onRawChange).toHaveBeenCalled()
    const saved = joinFrontmatter(onRawChange.mock.lastCall?.[0], body)
    expect(saved).toBe(note.replace('status: open', 'status: closed'))
  })
})
