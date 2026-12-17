import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodeSession } from '@x/shared/src/code-sessions.js'
import { WorkspaceSessionTabs } from './workspace-session-tabs'

const { refresh, invoke, sessions } = vi.hoisted(() => ({ refresh: vi.fn(), invoke: vi.fn(), sessions: [] as CodeSession[] }))
vi.mock('./use-code-sessions', () => ({ useCodeSessions: () => ({ sessions, refresh, statusOf: () => 'idle' }) }))
const unreadSessions = vi.hoisted(() => new Set<string>())
vi.mock('./session-read-state', () => ({ useUnreadCodeSessions: () => unreadSessions }))
afterEach(() => { cleanup(); vi.clearAllMocks(); sessions.length = 0; unreadSessions.clear() })
const session: CodeSession = { id: 's1', projectId: 'p', title: 'First conversation', agent: 'codex', cwd: '/wt',
  createdAt: '2026-09-01T00:00:00Z', worktree: { path: '/wt', branch: 'rowboat/one', baseBranch: 'main' } }

describe('workspace session tabs', () => {
  it('identifies the unread sibling session and clears its badge when read', () => {
    sessions.push(session, { ...session, id: 's2', title: 'Finished session' })
    unreadSessions.add('s2')
    const onSelect = vi.fn()
    const view = render(<WorkspaceSessionTabs session={session} onSelect={onSelect} />)
    const badge = screen.getByLabelText('1 unread · all for you')
    expect(badge.closest('[role="tab"]')).toHaveTextContent('Finished session')
    // Radix tabs choose on mouse down, as a native tab strip does (2026-12-12, the kit's Tabs).
    fireEvent.mouseDown(badge)
    expect(onSelect).toHaveBeenCalledWith('s2')
    unreadSessions.clear()
    view.rerender(<WorkspaceSessionTabs session={session} onSelect={onSelect} />)
    expect(screen.queryByLabelText('1 unread · all for you')).toBeNull()
  })
  it('shows only the selected worktree’s sessions, in stable order', () => {
    sessions.push({ ...session, id: 's2', title: 'Second conversation', createdAt: '2026-09-02T00:00:00Z' }, session,
      { ...session, id: 'other', title: 'Other worktree', worktree: { ...session.worktree!, path: '/elsewhere' } })
    const onSelect = vi.fn()
    render(<WorkspaceSessionTabs session={session} onSelect={onSelect} />)
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['First conversation', 'Second conversation'])
    expect(screen.queryByText('Other worktree')).toBeNull()
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Second conversation' }))
    expect(onSelect).toHaveBeenCalledWith('s2')
  })
  it('the plus creates and selects a new chat linked to the same workspace', async () => {
    sessions.push(session)
    Object.assign(window, { ipc: { invoke } })
    invoke.mockResolvedValue({ session: { ...session, id: 's2' } })
    const onSelect = vi.fn()
    render(<WorkspaceSessionTabs session={session} onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: 'New session in this thread' }))
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('s2'))
    expect(invoke).toHaveBeenCalledWith('codeSession:create', expect.objectContaining({ workspaceSessionId: 's1', projectId: 'p', isolation: 'worktree' }))
    expect(refresh).toHaveBeenCalled()
  })
})
