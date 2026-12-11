import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerAttachments, type ComposerAttachment } from './composer-attachments'

afterEach(cleanup)

const refs = { orgId: 'org', spaceId: 'space' }
const shot = (id: number, name: string, extra: Partial<ComposerAttachment> = {}): ComposerAttachment =>
    ({ id, name, mime: 'image/png', size: 2048, status: 'done', previewUrl: `blob:local/${name}`, ...extra })

describe('Composer attachments', () => {
    it('shows images as tiles that open in the viewer, and other files as chips', () => {
        render(<ComposerAttachments refs={refs} onRemove={() => {}} attachments={[
            shot(1, 'a.png'),
            { id: 2, name: 'spec.pdf', mime: 'application/pdf', size: 1024, status: 'done', hash: 'f'.repeat(64) },
        ]} />)
        expect(screen.queryByRole('button', { name: 'Preview spec.pdf' })).not.toBeInTheDocument()
        expect(screen.getByText('spec.pdf')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Preview a.png' }))
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        expect(screen.getAllByRole('img', { name: 'a.png' }).some((img) => img.getAttribute('src') === 'blob:local/a.png')).toBe(true)
    })

    it('shows the picture while it uploads', () => {
        render(<ComposerAttachments refs={refs} onRemove={() => {}} attachments={[shot(1, 'a.png', { status: 'uploading' })]} />)
        expect(screen.getByText('Uploading…')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Preview a.png' }).querySelector('img')).toHaveAttribute('src', 'blob:local/a.png')
    })

    it('removes an image from the tile and from the viewer', () => {
        const onRemove = vi.fn()
        render(<ComposerAttachments refs={refs} onRemove={onRemove} attachments={[shot(1, 'a.png'), shot(2, 'b.png')]} />)
        fireEvent.click(screen.getByRole('button', { name: 'Remove a.png' }))
        expect(onRemove).toHaveBeenLastCalledWith(1)
        fireEvent.click(screen.getByRole('button', { name: 'Preview b.png' }))
        expect(screen.getByText('2 of 2')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Remove from message' }))
        expect(onRemove).toHaveBeenLastCalledWith(2)
    })
})
