import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SlackImportPreviewPanel } from './slack-import-preview'
vi.mock('@/hooks/use-spaces', () => ({ refreshSpacesOrgs: vi.fn(), useSpacesOrgs: () => ({ orgs: [{ id: 'server', spaces: [{ name: 'general' }] }] }) }))
const invoke = vi.fn()
const preview = {
    channels: [{ id: 'C1', name: 'general', private: false, archived: false, messages: 3, replies: 1, authors: 2 }, { id: 'C2', name: 'private', private: true, archived: true, messages: 2, replies: 0, authors: 1 }],
    warnings: [{ code: 'unsupported_file', path: 'dms.json', detail: 'Unsupported file' }],
    records: { read: 6, accepted: 5, skipped: 1, superseded: 0 },
}
beforeEach(() => { invoke.mockReset().mockImplementation(async (channel: string) => channel === 'spaces:listSlackImports' ? { jobs: [] } : preview); Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } }) })
afterEach(cleanup)
const upload = () => fireEvent.change(screen.getByLabelText(/Slack export ZIP/), { target: { files: [new File(['zip'], 'export.zip')] } })
const chooseChannels = async () => {
    await screen.findByText('export.zip')
    fireEvent.click(screen.getByRole('button', { name: 'Choose channels' }))
    fireEvent.change(screen.getByLabelText('Slack workspace domain'), { target: { value: 'team.slack.com' } })
}
it('previews without writing, supports channel selection and warns about unsupported data', async () => {
    render(<SlackImportPreviewPanel orgId="server" />); upload(); await chooseChannels()
    await screen.findByLabelText('Select general')
    fireEvent.click(screen.getByLabelText('Select general'))
    expect(screen.getByText('1 channel selected').parentElement).toHaveTextContent('1 channel selected · 3 messages · 1 reply')
    expect(screen.getByText('Private · Archived')).toBeTruthy()
    expect(screen.getByText(/Name already in use/)).toBeVisible()
    expect(screen.getByRole('button', {name:'Next: People'})).toBeEnabled()
    expect(invoke).toHaveBeenCalledWith('spaces:previewSlackImport', { orgId: 'server', bytes: 'emlw' })
    expect(invoke.mock.calls.filter(([channel]) => channel === 'spaces:startSlackImport')).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Search Slack channels'), { target: { value: 'private' } })
    expect(screen.queryByLabelText('Select general')).toBeNull()
})
it('sums up preview warnings as a calm note, without codes or paths', async () => {
    const warnings = ['one.json', 'two.json'].map(path => ({ code: 'unsupported_file', path, detail: 'Unsupported file' }))
    invoke.mockImplementation(async channel => channel === 'spaces:listSlackImports' ? { jobs: [] } : { ...preview, warnings })
    render(<SlackImportPreviewPanel orgId="server" />); upload()
    fireEvent.click(await screen.findByText(/won’t come across, which is normal/))
    expect(screen.getByText('2 direct messages and other files that aren’t channels')).toBeVisible()
    expect(screen.queryByText(/two.json/)).toBeNull()
})
it('opens the guide and collapses it from the header or the end of the instructions', () => {
    render(<SlackImportPreviewPanel orgId="server" />)
    const header = screen.getByRole('button', { name: 'Slack import guide' })
    const guide = document.getElementById(header.getAttribute('aria-controls')!)!
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(guide).toHaveAttribute('inert')
    fireEvent.click(header)
    expect(header).toHaveAttribute('aria-expanded', 'true')
    expect(guide).not.toHaveAttribute('inert')
    fireEvent.click(header)
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(guide).toHaveAttribute('inert')
    fireEvent.click(header)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse guide' }))
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(guide).toHaveAttribute('inert')
    expect(header).toHaveFocus()
})
it('supports dropping a ZIP before entering the workspace domain', async () => {
    render(<SlackImportPreviewPanel orgId="server" />)
    expect(screen.queryByLabelText('Slack workspace domain')).toBeNull()
    expect(screen.getByRole('button', { name: 'Browse files' })).toBeVisible()
    const zone = screen.getByRole('group', { name: 'ZIP drop area' })
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['text'], 'notes.txt')] } })
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the original Slack export ZIP')
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['zip'], 'export.zip')] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Choose channels' }))
    fireEvent.click(screen.getByLabelText('Select general'))
    expect(screen.queryByRole('radio', { name: 'Link Rowboat profiles' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Next: People' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Slack workspace domain'), { target: { value: 'team.slack.com' } })
    expect(screen.getByRole('button', { name: 'Next: People' })).toBeEnabled()
})
it('clears stale selection and supports retry after a server refusal', async () => {
    let refused = false
    invoke.mockImplementation(async (channel: string) => { if (channel === 'spaces:listSlackImports') return { jobs: [] }; if (!refused) { refused = true; throw new Error('ZIP is corrupt') }; return preview })
    render(<SlackImportPreviewPanel orgId="server" />); upload()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'ZIP is corrupt')
    upload(); await chooseChannels(); await screen.findByLabelText('Select general')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('0 channels selected').parentElement).toHaveTextContent('0 channels selected · 0 messages · 0 replies')
})
it('rejects oversized archives before sending data', async () => {
    render(<SlackImportPreviewPanel orgId="server" />)
    const file = new File(['zip'], 'large.zip'); Object.defineProperty(file, 'size', { value: 101 * 1024 * 1024 })
    fireEvent.change(screen.getByLabelText(/Slack export ZIP/), { target: { files: [file] } })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('100 MiB'))
    expect(invoke).not.toHaveBeenCalledWith('spaces:previewSlackImport', expect.anything())
})

it('starts only selected channels after explicit confirmation and shows durable progress', async () => {
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:listSlackImports') return { jobs: [] }
        if (channel === 'spaces:listOrgMembers') return { members: [{ id: 'alex', kind: 'human', displayName: 'Alex Chen' }] }
        if (channel === 'spaces:previewSlackPeople') return { people: [
            { id:'U3',name:'New person',reason:'none',deactivated:false,candidates:[] },
            { id:'U1',name:'Alex C.',reason:'email',deactivated:true,candidates:[{id:'alex',name:'Alex Chen'}] },
        ] }
        if (channel === 'spaces:startSlackImport') return { id: 'job', workspace: 'team.slack.com', status: 'queued', channels: [{ id: 'C1', name: 'general', status: 'pending' }] }
        return preview
    })
    render(<SlackImportPreviewPanel orgId="server" />); upload()
    await chooseChannels()
    fireEvent.click(await screen.findByLabelText('Select general'))
    fireEvent.click(screen.getByRole('button', {name:'Next: People'}))
    fireEvent.click(await screen.findByRole('radio', {name:'Link Rowboat profiles'}))
    expect(screen.getByRole('list', {name:'Profile matches'})).toBeVisible()
    expect(screen.getByLabelText('Rowboat profile for New person')).toHaveValue('')
    const select = screen.getByLabelText('Rowboat profile for Alex C.')
    // An email match is only a suggestion: nothing is chosen until the admin picks it (2026-12-04 review).
    expect(select).toHaveValue('')
    expect(screen.getByText(/Deactivated in Slack/)).toBeVisible()
    fireEvent.change(select, { target: { value: 'alex' } })
    fireEvent.click(screen.getByRole('button', {name:'Start import'}))
    await screen.findByText('Import queued')
    expect(invoke).toHaveBeenCalledWith('spaces:startSlackImport', { orgId: 'server', bytes: 'emlw', workspace: 'team.slack.com', channelIds: ['C1'], links: [{ userId: 'U1', memberId: 'alex' }], existingChannels: 'skip' })
    expect(screen.queryByLabelText('Select general')).toBeNull()
})

it('chooses profiles on the People step, and keeps Slack authors by default', async () => {
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:listSlackImports') return { jobs: [] }
        if (channel === 'spaces:listOrgMembers') return { members: [] }
        if (channel === 'spaces:previewSlackPeople') return { people: [{ id:'U1',name:'Alex C.',reason:'none',deactivated:false,candidates:[] }] }
        if (channel === 'spaces:startSlackImport') return { id: 'job', workspace: 'team.slack.com', status: 'queued', channels: [] }
        return preview
    })
    render(<SlackImportPreviewPanel orgId="server" />); upload(); await chooseChannels()
    fireEvent.click(screen.getByLabelText('Select general'))
    fireEvent.click(screen.getByRole('button', { name: 'Next: People' }))
    expect(await screen.findByRole('radio', { name: 'Keep Slack profiles' })).toBeChecked()
    expect(screen.queryByRole('list', { name: 'Profile matches' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start import' }))
    await screen.findByText('Import queued')
    expect(invoke).toHaveBeenCalledWith('spaces:startSlackImport', expect.objectContaining({ links: [] }))
})

it('shows live progress within a single channel before it commits', async () => {
    invoke.mockResolvedValueOnce({ jobs: [{ id: 'job', workspace: 'team.slack.com', status: 'running',
        currentChannel: { id: 'C1', processed: 12 }, channels: [{ id: 'C1', name: 'general', messages: 30, status: 'pending' }] }] })
    invoke.mockResolvedValue({ jobs: [{ id: 'job', workspace: 'team.slack.com', status: 'completed',
        channels: [{ id: 'C1', name: 'general', messages: 30, status: 'imported' }] }] })
    render(<SlackImportPreviewPanel orgId="server" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Recent imports' }))
    const bar = await screen.findByRole('progressbar', { name: 'Import progress for team.slack.com' })
    expect(bar.getAttribute('aria-valuenow')).toBe('40')
    expect(bar.getAttribute('aria-valuetext')).toContain('#general · 12 of 30 messages checked')
    await screen.findByText('Import complete', {}, { timeout: 4000 })
    expect(bar.getAttribute('aria-valuenow')).toBe('100')
    expect(bar.getAttribute('aria-valuetext')).toBe('1 of 1 channel processed')
})
it('starts with every channel selected from the org menu, and toggles all off and on', async () => {
    render(<SlackImportPreviewPanel orgId="server" selectAll />); upload(); await chooseChannels()
    expect(await screen.findByText('2 channels selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Deselect all' }))
    expect(screen.getByText('0 channels selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(screen.getByText('2 channels selected')).toBeTruthy()
})
it('starts with no channel selected for a new space', async () => {
    render(<SlackImportPreviewPanel orgId="server" />); upload(); await chooseChannels()
    expect(await screen.findByText('0 channels selected')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Select all' })).toBeEnabled()
})
it('opens the channel step by saying these are the export’s channels', async () => {
    render(<SlackImportPreviewPanel orgId="server" />); upload(); await chooseChannels()
    expect(await screen.findByText('Here are the 2 channels from your Slack export')).toBeVisible()
    expect(screen.getByText(/We’ll import the ones you select, each as its own space/)).toBeVisible()
})
it('lists each channel with its state while an import runs', async () => {
    invoke.mockImplementation(async (channel: string) => channel === 'spaces:listSlackImports' ? { jobs: [{ id: 'job', workspace: 'team.slack.com', status: 'running', currentChannel: { id: 'C2', processed: 1 },
        channels: [{ id: 'C1', name: 'general', messages: 3, status: 'imported', spaceId: 'S1' }, { id: 'C2', name: 'random', messages: 2, status: 'pending', spaceId: 'S2' }, { id: 'C3', name: 'design', messages: 1, status: 'pending', spaceId: 'S3' }] }] } : preview)
    const onOpenSpace = vi.fn()
    render(<SlackImportPreviewPanel orgId="server" onOpenSpace={onOpenSpace} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Recent imports' }))
    expect(await screen.findByText(/Now importing/)).toHaveTextContent('Now importing #random · 1 of 2 messages checked')
    expect(screen.getByText('general').closest('li')).toHaveTextContent('Imported')
    expect(screen.getByText('random').closest('li')).toHaveTextContent('Importing')
    expect(screen.getByText('design').closest('li')).toHaveTextContent('Waiting')
    fireEvent.click(screen.getByRole('button', { name: 'Open space for #general' }))
    expect(onOpenSpace).toHaveBeenCalledWith('S1')
})
it('shows the import just started, with earlier ones folded away', async () => {
    const earlier = { id: 'old', workspace: 'team.slack.com', status: 'completed', createdAt: '2026-12-01T10:00:00.000Z', channels: [{ id: 'C2', name: 'private', messages: 2, status: 'imported', spaceId: 'S2' }] }
    const started = { id: 'new', workspace: 'team.slack.com', status: 'queued', createdAt: '2026-12-06T10:00:00.000Z', channels: [{ id: 'C1', name: 'general', messages: 3, status: 'pending', spaceId: 'S1' }] }
    let begun = false
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:listSlackImports') return { jobs: begun ? [started, earlier] : [earlier] }
        if (channel === 'spaces:listOrgMembers') return { members: [] }
        if (channel === 'spaces:previewSlackPeople') return { people: [] }
        if (channel === 'spaces:startSlackImport') { begun = true; return started }
        return preview
    })
    render(<SlackImportPreviewPanel orgId="server" />); upload(); await chooseChannels()
    fireEvent.click(screen.getByLabelText('Select general'))
    fireEvent.click(screen.getByRole('button', { name: 'Next: People' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start import' }))
    expect(await screen.findByText('· #general')).toBeVisible()
    expect(screen.getByText('Earlier imports (1)')).toBeVisible()
    expect(screen.getByText('· #private')).not.toBeVisible()
})
it('finishes the import from the Progress step', async () => {
    invoke.mockImplementation(async (channel: string) => channel === 'spaces:listSlackImports' ? { jobs: [{ id: 'job', workspace: 'team.slack.com', status: 'running', createdAt: '2026-12-06T10:00:00.000Z', channels: [{ id: 'C1', name: 'general', messages: 3, status: 'pending', spaceId: 'S1' }] }] } : preview)
    const onFinish = vi.fn()
    render(<SlackImportPreviewPanel orgId="server" onFinish={onFinish} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Recent imports' }))
    fireEvent.click(screen.getByRole('button', { name: 'Finish import' }))
    expect(onFinish).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Browse files' })).toBeVisible()
})
