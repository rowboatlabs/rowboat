import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Some of the view's modules listen on ipc as they load.
vi.hoisted(() => { (globalThis as { ipc?: unknown }).ipc = { invoke: async () => ({}), on: () => () => {}, send: () => {} } })

import { MeetingsView } from './meetings-view'

// A to-do's source chip opens its meeting (2026-12-22, sprint T6): an
// upcoming one opens on its row, one no longer listed opens as its file.

const inTwoHours = new Date(Date.now() + 2 * 60 * 60 * 1000)
const event = {
  id: 'ev42',
  summary: 'Board sync',
  start: { dateTime: inTwoHours.toISOString() },
  end: { dateTime: new Date(inTwoHours.getTime() + 30 * 60 * 1000).toISOString() },
  htmlLink: 'https://calendar.google.com/event?eid=ev42',
}
const invoke = vi.fn(async (channel: string, args?: unknown): Promise<unknown> => {
  if (channel === 'oauth:getState') return { config: { google: { connected: true } } }
  if (channel === 'workspace:exists') return { exists: (args as { path: string }).path === 'calendar_sync' }
  if (channel === 'workspace:readdir') return [{ kind: 'file', name: 'ev42.json', path: 'calendar_sync/ev42.json' }]
  if (channel === 'workspace:readFile') return { data: JSON.stringify(event) }
  return {}
})

beforeEach(() => {
  invoke.mockClear()
  vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
})
afterEach(() => { cleanup() })

const view = (source: string, onOpenNote = vi.fn()) => {
  render(<MeetingsView onOpenNote={onOpenNote} onTakeMeetingNotes={() => {}} meetingState="idle" focusEvent={{ source, n: 1 }} />)
  return onOpenNote
}

describe('opening a meeting from a to-do', () => {
  it('opens an upcoming meeting on its row', async () => {
    const onOpenNote = view('calendar_sync/ev42.json')
    expect(await screen.findByRole('button', { name: 'Open in Google Calendar' })).toBeInTheDocument()
    expect(onOpenNote).not.toHaveBeenCalled()
  })

  it('opens a meeting that is no longer listed as its file', async () => {
    const onOpenNote = view('calendar_sync/gone.json')
    await waitFor(() => expect(onOpenNote).toHaveBeenCalledWith('calendar_sync/gone.json'))
    expect(screen.queryByRole('button', { name: 'Open in Google Calendar' })).toBeNull()
  })
})
