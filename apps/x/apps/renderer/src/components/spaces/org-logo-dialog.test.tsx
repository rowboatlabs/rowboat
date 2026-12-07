import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrgLogoDialog } from './org-logo-dialog'
import { OrgMonogram } from './atoms'
import { resetOrgLogosForTest } from '@/hooks/use-org-logo'

// The org's logo (2026-12-07): read once per org, drawn wherever the org is, set by an admin after a square crop.

vi.mock('./image-crop-dialog', () => ({
    ImageCropDialog: ({ onCropped }: { onCropped: (image: { bytes: string; mime: 'image/png'; preview: string }) => void }) =>
        <button type="button" onClick={() => onCropped({ bytes: 'AQID', mime: 'image/png', preview: 'data:image/png;base64,AQID' })}>Use image</button>,
}))

const org = { id: 'org-1', name: 'Rowboat Labs', address: 'rowboat.team' }
const hash = 'c'.repeat(64)
const invoke = vi.fn()
let logoUrl: string | undefined
beforeEach(() => {
    resetOrgLogosForTest()
    invoke.mockReset()
    logoUrl = undefined
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:getOrgLogo') return logoUrl ? { logoUrl } : {}
        if (channel === 'spaces:setOrgLogo') return { logoUrl: `https://rowboat.team/v1/images/${hash}` }
        if (channel === 'spaces:clearOrgLogo') return {}
        if (channel === 'spaces:getProfileImage') return { src: 'data:image/png;base64,LOGO' }
        throw new Error(`unexpected ${channel}`)
    })
    Object.assign(window, { ipc: { invoke, on: () => () => {} } })
})
afterEach(cleanup)

it('draws the monogram until the org has a logo, then the logo', async () => {
    logoUrl = `https://rowboat.team/v1/images/${hash}`
    const { container } = render(<OrgMonogram org={org} />)
    expect(container).toHaveTextContent('RT')
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,LOGO'))
    expect(invoke).toHaveBeenCalledWith('spaces:getProfileImage', { orgId: 'org-1', hash })
})

it('uploads the cropped logo on Save, and every view of the org redraws', async () => {
    const close = vi.fn()
    const { container } = render(<><OrgMonogram org={org} /><OrgLogoDialog org={org} onClose={close} /></>)
    fireEvent.change(screen.getByLabelText('Logo'), { target: { files: [new File(['png'], 'logo.png', { type: 'image/png' })] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Use image', hidden: true }))
    expect(await screen.findByAltText('Logo preview')).toHaveAttribute('src', 'data:image/png;base64,AQID')
    expect(invoke.mock.calls.some(([channel]) => channel === 'spaces:setOrgLogo')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(invoke).toHaveBeenCalledWith('spaces:setOrgLogo', { orgId: 'org-1', bytes: 'AQID', mime: 'image/png' })
    await waitFor(() => expect(container.querySelector('img[src="data:image/png;base64,LOGO"]')).not.toBeNull())
})

it('removes the logo only on Save', async () => {
    logoUrl = `https://rowboat.team/v1/images/${hash}`
    const close = vi.fn()
    render(<OrgLogoDialog org={org} onClose={close} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove logo' }))
    expect(invoke.mock.calls.some(([channel]) => channel === 'spaces:clearOrgLogo')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:clearOrgLogo', { orgId: 'org-1' }))
    expect(close).toHaveBeenCalled()
})

it('refuses an unsupported file before cropping', () => {
    render(<OrgLogoDialog org={org} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Logo'), { target: { files: [new File(['x'], 'x.svg', { type: 'image/svg+xml' })] } })
    expect(screen.getByRole('alert')).toHaveTextContent('PNG, JPEG')
})
