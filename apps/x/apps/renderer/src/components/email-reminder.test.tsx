import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { blocks } from '@x/shared'
import { ThreadDetail } from './email-view'
import { ReminderTriggerToggle, SnoozePicker } from './email-snooze-picker'
import { reminderOptions } from '@/lib/email-reminders'

// Follow-up reminders (2026-12-19): the banner on a thread with a reminder,
// and the picker as the reminder uses it.

vi.hoisted(() => {
  ;(window as unknown as { ipc: unknown }).ipc = {
    invoke: async () => ({}),
    on: () => () => {},
    send: () => {},
  }
})

afterEach(cleanup)

const thread: blocks.GmailThread = {
  threadId: 't1',
  threadUrl: 'https://mail.google.com/mail/u/0/#all/t1',
  subject: 'Proposal',
  messages: [{ id: 'm1', from: 'Me <me@acme.com>', to: 'ana@example.com', date: '2026-12-15T10:00:00Z', body: 'Any thoughts?' }],
}

describe('ThreadDetail reminder banner', () => {
  it('offers follow up, remind again and dismiss on a due reminder', () => {
    const onReminder = vi.fn()
    render(<ThreadDetail thread={{ ...thread, reminderDueAt: '2026-12-17T10:00:00Z' }} onClose={() => {}} onReminder={onReminder} />)
    expect(screen.getByRole('status').textContent).toMatch(/^No reply since .*Time to follow up\?/)
    fireEvent.click(screen.getByRole('button', { name: /Remind again/ }))
    expect(onReminder).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 't1' }), 'edit')
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/ }))
    expect(onReminder).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 't1' }), 'dismiss')
    // Follow up opens the reply composer under the thread.
    fireEvent.click(screen.getByRole('button', { name: /Follow up/ }))
    expect(screen.getByRole('button', { name: /Send/ })).toBeTruthy()
  })

  it('says when a waiting reminder comes, with change and remove', () => {
    render(<ThreadDetail thread={{ ...thread, reminderAt: '2027-01-05T10:00:00Z' }} onClose={() => {}} onReminder={() => {}} />)
    expect(screen.getByRole('status').textContent).toMatch(/^Reminder set for /)
    expect(screen.getByRole('button', { name: /Change/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Remove/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Follow up/ })).toBeNull()
  })

  it('shows nothing without a reminder', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} onReminder={() => {}} />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('the reminder picker', () => {
  it('lists the reminder picks, removes a set one, and toggles "only if no one replies"', () => {
    const onPick = vi.fn()
    const onUnsnooze = vi.fn()
    const onChange = vi.fn()
    render(
      <SnoozePicker
        open
        onOpenChange={() => {}}
        snoozedUntil="2027-01-05T10:00:00Z"
        title="Remind me…"
        optionsFor={reminderOptions}
        submitLabel="Remind"
        currentPrefix="Reminder set for"
        clearLabel="Remove reminder"
        onPick={onPick}
        onUnsnooze={onUnsnooze}
      >
        <ReminderTriggerToggle trigger="no_reply" onChange={onChange} />
      </SnoozePicker>,
    )
    expect(screen.getByRole('heading').textContent).toMatch(/^Reminder set for /)
    const options = screen.getAllByRole('option').map((o) => o.textContent)
    expect(options.map((o) => o?.match(/^(In 2 days|In 3 days|In 1 week|Remove reminder)/)?.[1])).toEqual(['In 2 days', 'In 3 days', 'In 1 week', 'Remove reminder'])
    fireEvent.click(screen.getAllByRole('option')[3])
    expect(onUnsnooze).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('switch', { name: 'Only if no one replies' }))
    expect(onChange).toHaveBeenCalledWith('always')
  })
})
