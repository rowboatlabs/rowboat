import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { RoleColorSwatches, RoleLabel } from './role-label'
import { MemberKindBadge } from './atoms'

// Agent roles (2026-12-25): the colored label beside an agent's name, drawn
// from the color's name Harbor stores.

describe('RoleLabel', () => {
    it('shows the label in its color, and nothing for an agent without a role', () => {
        const { container, rerender } = render(<RoleLabel role={{ preset: 'support', label: 'Customer Support', color: 'amber' }} />)
        const tag = screen.getByText('Customer Support')
        expect(tag).toHaveAttribute('data-role-color', 'amber')
        expect(tag.className).toContain('bg-role-amber-wash')
        rerender(<RoleLabel role={undefined} />)
        expect(container).toBeEmptyDOMElement()
    })

    it('shows each specialization beside its parent role', () => {
        render(<RoleLabel role={{ label: 'DevOps', color: 'orange', specializations: ['Infrastructure', 'SRE'] }} />)
        for (const label of ['Infrastructure', 'SRE']) {
            expect(screen.getByTitle(label)).toHaveTextContent(label)
            expect(screen.getByTitle(label)).toHaveClass('text-role-orange-ink')
        }
    })

    it('leads an agent’s badges, before its kind; a person gets neither', () => {
        const { container, rerender } = render(<MemberKindBadge member={{ kind: 'agent', agentKind: 'hermes', agentConnection: 'plugin', agentRole: { label: 'Meme Lord', color: 'red' } }} />)
        const labels = Array.from(container.querySelectorAll('span')).map((s) => s.textContent)
        expect(labels[0]).toBe('Meme Lord')
        rerender(<MemberKindBadge member={{ kind: 'human' }} />)
        expect(container).toBeEmptyDOMElement()
    })
})

describe('RoleColorSwatches', () => {
    it('offers all twelve, marks the chosen one, and picks another', () => {
        const onChange = vi.fn()
        render(<RoleColorSwatches value="blue" onChange={onChange} />)
        expect(screen.getAllByRole('radio')).toHaveLength(12)
        expect(screen.getByRole('radio', { name: 'blue' })).toHaveAttribute('aria-checked', 'true')
        fireEvent.click(screen.getByRole('radio', { name: 'lime' }))
        expect(onChange).toHaveBeenCalledWith('lime')
    })
})

it('shows a role icon and workflow on hover', async () => {
    render(<RoleLabel role={{ preset: 'engineering', label: 'Engineering', color: 'blue' }} />)
    const tag = screen.getByText('Engineering')
    expect(tag.querySelector('svg')).toBeTruthy()
    fireEvent.pointerEnter(tag, { pointerType: 'mouse' })
    expect(await screen.findByText(/Suggested tools · GitHub/)).toBeInTheDocument()
})
