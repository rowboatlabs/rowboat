import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SnippetPalette } from './email-snippet-palette'

type Snippet = { id: string; name: string; body: string; updatedAt: string }
let store: Snippet[]
const invoke = vi.fn(async (channel: string, args: { id?: string; name?: string; body?: string }) => {
  if (channel === 'gmail:getSnippets') return { snippets: [...store].sort((a, b) => a.name.localeCompare(b.name)) }
  if (channel === 'gmail:saveSnippet') {
    const snippet = { id: args.id ?? `id-${store.length + 1}`, name: args.name!, body: args.body!, updatedAt: '' }
    store = [...store.filter((s) => s.id !== snippet.id), snippet]
    return { ok: true, snippet }
  }
  if (channel === 'gmail:deleteSnippet') {
    store = store.filter((s) => s.id !== args.id)
    return { ok: true }
  }
  throw new Error(channel)
})

beforeEach(() => {
  store = [
    { id: 'a', name: 'Availability', body: "I'm free Tuesday afternoon.", updatedAt: '' },
    { id: 't', name: 'Thanks', body: 'Thanks {first_name}!', updatedAt: '' },
  ]
  invoke.mockClear()
  ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})
afterEach(cleanup)

function renderPalette() {
  const onInsert = vi.fn()
  render(<SnippetPalette open onOpenChange={() => {}} onInsert={onInsert} />)
  return { onInsert }
}

describe('SnippetPalette', () => {
  it('lists snippets and inserts the one picked', async () => {
    const { onInsert } = renderPalette()
    fireEvent.click(await screen.findByText('Thanks'))
    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ id: 't' }))
  })

  it('filters by name and by body', async () => {
    renderPalette()
    await screen.findByText('Thanks')
    const search = screen.getByPlaceholderText('Search snippets…')
    fireEvent.change(search, { target: { value: 'tuesday' } })
    await waitFor(() => expect(screen.queryByText('Thanks')).toBeNull())
    expect(screen.getByText('Availability')).toBeTruthy()
    // "New snippet" stays reachable whatever the search.
    expect(screen.getByText('New snippet')).toBeTruthy()
  })

  it('creates a snippet and shows it in the list', async () => {
    renderPalette()
    fireEvent.click(await screen.findByText('New snippet'))
    fireEvent.change(screen.getByLabelText('Snippet name'), { target: { value: 'Intro' } })
    fireEvent.change(screen.getByLabelText('Snippet text'), { target: { value: 'Hi {first_name},' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(invoke).toHaveBeenCalledWith('gmail:saveSnippet', { id: undefined, name: 'Intro', body: 'Hi {first_name},' })
    expect(await screen.findByText('Intro')).toBeTruthy()
  })

  it('edits and deletes from the edit button', async () => {
    renderPalette()
    await screen.findByText('Thanks')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Thanks' }))
    expect((screen.getByLabelText('Snippet name') as HTMLInputElement).value).toBe('Thanks')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })) })
    expect(invoke).toHaveBeenCalledWith('gmail:deleteSnippet', { id: 't' })
    await waitFor(() => expect(screen.queryByText('Thanks')).toBeNull())
    expect(screen.getByText('Availability')).toBeTruthy()
  })
})
