import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BackgroundUsage, UsageCommand } from '@x/shared/dist/background-usage.js'
import { BackgroundUsagePanel } from './background-usage-panel'

const usage: BackgroundUsage = {
  day: '2026-12-31', limit: 0, extra: 0, used: 1000, paused: null,
  byKind: {
    classifier: { calls: 1, input: 150, output: 50, total: 200, unknown: 0 },
    graph: { calls: 1, input: 600, output: 200, total: 800, unknown: 0 },
  },
}

async function openPanel(initial: BackgroundUsage = usage) {
  vi.useFakeTimers()
  const invoke = vi.fn<(channel: string, command: UsageCommand) => Promise<BackgroundUsage>>()
    .mockResolvedValue(initial)
  vi.stubGlobal('ipc', { invoke })
  render(<BackgroundUsagePanel />)
  await act(() => vi.advanceTimersByTimeAsync(0))
  return invoke
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => act(async () => { fireEvent.click(button(name)) })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('ignores stale polls after a pause and resumes on request', async () => {
  const invoke = await openPanel()
  let finishPoll!: (value: BackgroundUsage) => void
  invoke.mockReturnValueOnce(new Promise(resolve => { finishPoll = resolve }))
    .mockResolvedValueOnce({ ...usage, paused: 'manual' })
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(invoke).toHaveBeenCalledTimes(2)
  await click('Pause')
  expect(invoke).toHaveBeenLastCalledWith('usage:background', { type: 'pause' })
  await act(async () => { finishPoll(usage) })
  expect(screen.getByRole('status')).toHaveTextContent('Paused')
  await click('Resume')
  expect(invoke).toHaveBeenLastCalledWith('usage:background', { type: 'resume' })
  expect(screen.getByRole('status')).toHaveTextContent('Enabled')
})

it('cancels an edit with Escape and restores focus without saving', async () => {
  const invoke = await openPanel()
  await click('Edit limit')
  const input = screen.getByRole('textbox', { name: 'Daily token limit' })
  fireEvent.change(input, { target: { value: '1000' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  await act(() => vi.advanceTimersByTimeAsync(20))
  expect(button('Edit limit')).toHaveFocus()
  expect(screen.getByText('Unlimited')).toBeVisible()
  expect(invoke).toHaveBeenCalledTimes(1)
})

it('retains the draft across polling and failed saves', async () => {
  const invoke = await openPanel()
  expect(screen.getByText('Unlimited')).toBeVisible()
  await click('Edit limit')
  const input = screen.getByRole('textbox', { name: 'Daily token limit' })
  fireEvent.change(input, { target: { value: '1000000001' } })
  expect(button('Save limit')).toBeDisabled()
  fireEvent.change(input, { target: { value: '1000' } })
  invoke.mockResolvedValueOnce({ ...usage, limit: 2000 })
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(input).toHaveValue('1000')

  invoke.mockRejectedValueOnce(new Error('Disk full'))
  await click('Save limit')
  expect(screen.getByRole('alert')).toHaveTextContent('Disk full')
  expect(button('Save limit')).toBeDisabled()
  await click('Refresh')
  expect(invoke).toHaveBeenLastCalledWith('usage:background', { type: 'status' })
  expect(input).toHaveValue('1000')

  invoke.mockResolvedValueOnce({ ...usage, limit: 1000, paused: 'limit' })
  await click('Save limit')
  expect(invoke).toHaveBeenLastCalledWith('usage:background', { type: 'setLimit', limit: 1000 })
  expect(screen.getByRole('status')).toHaveTextContent('Limit reached')
})

it('extends only today when the limit has been reached', async () => {
  const invoke = await openPanel({ ...usage, limit: 1000, paused: 'limit' })
  invoke.mockResolvedValueOnce({ ...usage, limit: 1000, extra: 10000 })
  await click('Add 10,000 today')
  expect(invoke).toHaveBeenLastCalledWith('usage:background', { type: 'extend' })
  expect(screen.getByText('+10,000 today')).toBeVisible()
})

it('distinguishes a missing usage report from an unsplit token total', async () => {
  await openPanel({
    ...usage,
    byKind: {
      classifier: { calls: 1, input: 0, output: 0, total: 0, unknown: 1 },
      graph: { calls: 1, input: 0, output: 0, unknown: 0, total: 1000 },
    },
  })
  const email = within(screen.getByRole('row', { name: /Email classification/ }))
  const graph = within(screen.getByRole('row', { name: /Knowledge graph/ }))
  expect(email.getAllByText('Unavailable')).toHaveLength(3)
  expect(graph.getAllByText('Unavailable')).toHaveLength(2)
  expect(graph.getByText('1,000')).toBeVisible()
  expect(screen.getByText(/did not report usage for 1 call/)).toBeVisible()
})
