import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SlackSuggestionQueue } from './slack-suggestion-queue'

afterEach(cleanup)

it('keeps a dismissed sender collapsed and reopens or approves only the chosen sender', async () => {
    const sender = {
        workspace: 'team.slack.com', userId: 'old', name: 'Slack name', deactivated: true,
        memberId: 'member', memberName: 'New name', email: 'reused@example.org', dismissed: false,
        destinations: [{ spaceId: 'design', spaceName: 'design', onRoster: true, archived: false }],
    }
    let rows = [sender, { ...sender, userId: 'other', name: 'Other sender', dismissed: true }]
    const invoke = vi.fn(async (channel, input) => {
        if (channel === 'spaces:listSlackSuggestions') return { suggestions: rows }
        if (input.action === 'approve') rows = rows.filter(row => row.userId !== input.userId)
        else rows = rows.map(row => row.userId === input.userId ? { ...row, dismissed: input.action === 'dismiss' } : row)
        return { reviewed: true }
    })
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
    render(<SlackSuggestionQueue orgId="org" />)
    const first = (await screen.findByText('Slack name')).closest('li')!
    expect(first).toHaveTextContent('Deactivated in Slack')
    expect(first).toHaveTextContent('reused@example.org → New name')
    fireEvent.click(within(first).getByText('Dismiss'))
    const summary = await screen.findByText('Dismissed (2)')
    expect(summary.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(summary)
    fireEvent.click(within(screen.getByText('Slack name').closest('li')!).getByText('Reopen'))
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(screen.queryByText('Slack name')).toBeNull())
    expect(screen.getByText('Dismissed (1)')).toBeVisible()
    expect(invoke).toHaveBeenCalledWith('spaces:reviewSlackSuggestion', { orgId: 'org', ...sender, action: 'approve' })
})
