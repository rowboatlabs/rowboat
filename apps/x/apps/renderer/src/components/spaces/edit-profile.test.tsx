import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditProfile } from './edit-profile'
import { MemberAvatar, MemberProfilePopover } from './atoms'
import { SpaceProfilesProvider } from './member-text'
import { SpaceRefsProvider, SpaceNavContext } from './space-nav'
import type { spaces } from '@x/shared'

const apply = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-space-members', () => ({ applyProfileUpdate: apply, usePeopleOnline: () => new Set(['me', 'other']) }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
// jsdom draws no canvas: the crop step (image-crop-dialog.tsx, 2026-12-07) hands back a fixed square.
vi.mock('./image-crop-dialog', () => ({
    ImageCropDialog: ({ onCropped }: { onCropped: (image: { bytes: string; mime: 'image/png'; preview: string }) => void }) =>
        <button type="button" onClick={() => onCropped({ bytes: 'AQID', mime: 'image/png', preview: 'data:image/png;base64,AQID' })}>Use image</button>,
}))
const member = { id: 'me', displayName: 'Harsh', title: 'Engineer', role: 'member', kind: 'human' } as spaces.Member
const invoke = vi.fn()
const close = vi.fn()
beforeEach(() => {
    vi.clearAllMocks()
    invoke.mockImplementation(async (channel: string, args: Record<string, string>) => {
        if (channel === 'spaces:getProfile') return { member }
        if (channel === 'spaces:updateProfile') return { member: { ...member, displayName: args.displayName, title: args.title } }
        if (channel === 'spaces:clearAvatar') return { member }
        if (channel === 'spaces:getProfileImage') return { src: 'data:image/png;base64,AA==' }
        return { member }
    })
    Object.assign(window, { ipc: { invoke, on: () => () => {} } })
})
afterEach(cleanup)

describe('profile editing', () => {
    it('loads and saves normalized values in the selected organization', async () => {
        render(<EditProfile orgId="selected-org" orgName="Rowboat" onClose={close} />)
        const name = await screen.findByLabelText('Display name')
        fireEvent.change(name, { target: { value: ' Harsh   V ' } })
        fireEvent.change(screen.getByLabelText('Job title'), { target: { value: '' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
        await waitFor(() => expect(close).toHaveBeenCalled())
        expect(invoke).toHaveBeenCalledWith('spaces:updateProfile', { orgId: 'selected-org', displayName: 'Harsh V', title: '' })
        expect(apply).toHaveBeenCalledWith('selected-org', expect.objectContaining({ displayName: 'Harsh V', title: '' }))
    })
    it('cancel leaves all profile fields unchanged', async () => {
        render(<EditProfile orgId="org" onClose={close} />)
        fireEvent.change(await screen.findByLabelText('Display name'), { target: { value: 'Unsaved' } })
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(close).toHaveBeenCalled()
        // Reads only: the profile, and your Slack identities below it (harbor spec §8 Slack channels, 2026-12-10).
        expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['spaces:getProfile', 'spaces:getSlack'])
    })
    it('offers the one switch for your Rowboat only where the server runs it; off, it shows nothing else, and it acts at once (2026-12-25)', async () => {
        const { unmount } = render(<EditProfile orgId="plain-org" onClose={close} />)
        await screen.findByLabelText('Display name')
        expect(screen.queryByRole('switch', { name: 'Turn on your Rowboat' })).toBeNull()
        unmount()

        invoke.mockImplementation(async (channel: string, args: Record<string, unknown>) => {
            if (channel === 'spaces:getProfile') return { member, serverRowboat: true }
            if (channel === 'spaces:setOwnAgent') return { member: { ...member, ...(args.home ? { home: true } : {}) } }
            return { member }
        })
        render(<EditProfile orgId="agent-org" onClose={close} />)
        const on = await screen.findByRole('switch', { name: 'Turn on your Rowboat' })
        // Off until the person turns it on, and what it does unasked is not offered before then.
        expect(on).not.toBeChecked()
        expect(screen.queryByRole('switch', { name: 'Proactive' })).toBeNull()
        expect(screen.queryByRole('switch', { name: 'Answer when I’m mentioned' })).toBeNull()
        fireEvent.click(on)
        await waitFor(() => expect(on).toBeChecked())
        // Only that switch is sent, so the server turns on nothing that acts unasked.
        expect(invoke).toHaveBeenCalledWith('spaces:setOwnAgent', { orgId: 'agent-org', home: true })
        expect(apply).toHaveBeenCalledWith('agent-org', expect.objectContaining({ home: true }))
        expect(screen.getByRole('switch', { name: 'Proactive' })).not.toBeChecked()
        expect(screen.getByRole('switch', { name: 'Answer when I’m mentioned' })).not.toBeChecked()
        // No Save needed, and the dialog stays open.
        expect(close).not.toHaveBeenCalled()
        // Off again: the server turns the rest off with it, and they are no longer offered.
        fireEvent.click(on)
        await waitFor(() => expect(on).not.toBeChecked())
        expect(invoke).toHaveBeenCalledWith('spaces:setOwnAgent', { orgId: 'agent-org', home: false })
        expect(screen.queryByRole('switch', { name: 'Proactive' })).toBeNull()
    })
    it('with it on, Proactive and “Answer when I’m mentioned” are each their own switch (2026-12-25)', async () => {
        let current: typeof member & { home?: boolean; proactive?: boolean; answersMentions?: boolean } = { ...member, home: true }
        invoke.mockImplementation(async (channel: string, args: Record<string, unknown>) => {
            if (channel === 'spaces:getProfile') return { member: current, serverRowboat: true }
            if (channel === 'spaces:setOwnAgent') {
                current = { ...current, ...args, orgId: undefined } as typeof current
                return { member: current }
            }
            return { member }
        })
        render(<EditProfile orgId="on-org" onClose={close} />)
        const proactive = await screen.findByRole('switch', { name: 'Proactive' })
        const answers = screen.getByRole('switch', { name: 'Answer when I’m mentioned' })
        expect(proactive).not.toBeChecked()
        expect(answers).not.toBeChecked()
        fireEvent.click(proactive)
        await waitFor(() => expect(proactive).toBeChecked())
        expect(invoke).toHaveBeenCalledWith('spaces:setOwnAgent', { orgId: 'on-org', proactive: true })
        expect(answers).not.toBeChecked()
        fireEvent.click(answers)
        await waitFor(() => expect(answers).toBeChecked())
        expect(invoke).toHaveBeenCalledWith('spaces:setOwnAgent', { orgId: 'on-org', answersMentions: true })
        expect(apply).toHaveBeenCalledWith('on-org', expect.objectContaining({ home: true, proactive: true, answersMentions: true }))
        fireEvent.click(answers)
        await waitFor(() => expect(answers).not.toBeChecked())
        expect(invoke).toHaveBeenCalledWith('spaces:setOwnAgent', { orgId: 'on-org', answersMentions: false })
        expect(close).not.toHaveBeenCalled()
    })
    it('says why when the server refuses the switch, and leaves it as it was', async () => {
        invoke.mockImplementation(async (channel: string) => {
            if (channel === 'spaces:getProfile') return { member, serverRowboat: true }
            if (channel === 'spaces:setOwnAgent') throw new Error("Error invoking remote method 'spaces:setOwnAgent': Error: Your Rowboat on the server bills to your Rowboat account, and you have none here.")
            return { member }
        })
        render(<EditProfile orgId="no-account-org" onClose={close} />)
        const toggle = await screen.findByRole('switch', { name: 'Turn on your Rowboat' })
        fireEvent.click(toggle)
        expect(await screen.findByText('Your Rowboat on the server bills to your Rowboat account, and you have none here.')).toBeInTheDocument()
        expect(toggle).not.toBeChecked()
    })
    it('uploads a chosen photo only on Save', async () => {
        render(<EditProfile orgId="upload-org" onClose={close} />)
        await screen.findByLabelText('Display name')
        fireEvent.change(screen.getByLabelText('Profile photo'), { target: { files: [new File(['png'], 'photo.png', { type: 'image/png' })] } })
        // The stand-in sits outside the profile dialog, which hides it from the accessibility tree.
        fireEvent.click(await screen.findByRole('button', { name: 'Use image', hidden: true }))
        await screen.findByAltText('Profile preview')
        expect(invoke.mock.calls.some(([channel]) => channel === 'spaces:setAvatar')).toBe(false)
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setAvatar', { orgId: 'upload-org', bytes: 'AQID', mime: 'image/png' }))
    })
    it('keeps failed saves open and allows retry', async () => {
        render(<EditProfile orgId="org" onClose={close} />)
        await screen.findByLabelText('Display name')
        invoke.mockRejectedValueOnce(new Error('Server unavailable'))
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('Server unavailable')
        expect(close).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
        await waitFor(() => expect(close).toHaveBeenCalled())
    })
    it('rejects blank names and unsupported photos before sending', async () => {
        render(<EditProfile orgId="org" onClose={close} />)
        fireEvent.change(await screen.findByLabelText('Display name'), { target: { value: '  ' } })
        expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
        fireEvent.change(screen.getByLabelText('Profile photo'), { target: { files: [new File(['x'], 'x.svg', { type: 'image/svg+xml' })] } })
        expect(screen.getByRole('alert')).toHaveTextContent('PNG, JPEG')
        expect(invoke.mock.calls.every(([channel]) => channel !== 'spaces:setAvatar')).toBe(true)
    })
    it('does not remove a photo until Save', async () => {
        invoke.mockResolvedValueOnce({ member: { ...member, avatarUrl: 'https://org/v1/images/' + 'a'.repeat(64) } })
        render(<EditProfile orgId="photo-org" onClose={close} />)
        fireEvent.click(await screen.findByRole('button', { name: 'Remove photo' }))
        expect(invoke.mock.calls.some(([channel]) => channel === 'spaces:clearAvatar')).toBe(false)
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:clearAvatar', { orgId: 'photo-org' }))
    })
})

function profile(person: spaces.Member, selfId = 'me') {
    const openDirect = vi.fn()
    render(<SpaceRefsProvider refs={{ orgId: 'profile-org', orgAddress: 'org.test', spaceId: 'space' }}>
        <SpaceProfilesProvider members={[person]} here={new Set([person.id])} selfId={selfId}>
            <SpaceNavContext.Provider value={{ onOpenFile: vi.fn(), onOpenDirect: openDirect }}>
                <MemberProfilePopover id={person.id}><button>Open profile</button></MemberProfilePopover>
            </SpaceNavContext.Provider>
        </SpaceProfilesProvider>
    </SpaceRefsProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Open profile' }))
    return openDirect
}

it('shows title and presence and offers editing only for your own profile', async () => {
    profile(member)
    expect(screen.getByRole('dialog')).toHaveTextContent('Engineer')
    expect(screen.getByText('Online')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }))
    expect(await screen.findByLabelText('Display name')).toHaveValue('Harsh')
})
it('opens a DM with another member from the profile panel', () => {
    const openDirect = profile({ ...member, id: 'other' })
    expect(screen.queryByRole('button', { name: 'Edit profile' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Message' }))
    expect(openDirect).toHaveBeenCalledWith('profile-org', 'other')
})
it('offers no Mention or Message for someone else’s personal agent, and both to its owner (2026-10-30)', () => {
    const agent = { id: 'claude', displayName: 'Claude Code', role: 'member', kind: 'agent', agentConnection: 'local', personal: true, ownerId: 'owner' } as spaces.Member
    profile(agent, 'me')
    expect(screen.queryByRole('button', { name: 'Mention' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Message' })).not.toBeInTheDocument()
    cleanup()
    profile(agent, 'owner')
    expect(screen.getByRole('button', { name: 'Mention' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Message' })).toBeInTheDocument()
})
it('loads photos through the selected org and falls back to initials on decode failure', async () => {
    const { container } = render(<MemberAvatar id="me" name="Harsh V" orgId="avatar-org" avatarUrl={'https://org/v1/images/' + 'b'.repeat(64)} />)
    await waitFor(() => expect(container.querySelector('img')).toBeTruthy())
    expect(invoke).toHaveBeenCalledWith('spaces:getProfileImage', { orgId: 'avatar-org', hash: 'b'.repeat(64) })
    fireEvent.error(container.querySelector('img')!)
    expect(screen.getByText('HV')).toBeInTheDocument()
})

it('uses server presence even when profile preferences have not caught up', () => {
    profile({ ...member, availability: { manualAway: true } })
    expect(screen.getByText('Online')).toBeInTheDocument()
})
