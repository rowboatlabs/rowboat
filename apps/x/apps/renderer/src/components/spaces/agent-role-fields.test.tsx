import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { useAgentRole } from '@/hooks/use-agent-role'
import { RoleFields } from './agent-role-fields'

afterEach(cleanup)

const source = {
    id: 'iris', displayName: 'Iris', kind: 'agent', role: 'member',
    agentRole: { label: 'QA Lead', color: 'teal', specializations: ['Automation'], template: true },
    title: 'Tests releases', instructions: 'Check the release build.',
} as spaces.Member

function Form() {
    const state = useAgentRole({ preset: 'engineering', label: 'Engineering', color: 'blue' })
    const [instructions, setInstructions] = useState('Keep this.')
    const [title, setTitle] = useState('')
    return <>
        <RoleFields name="Scout" state={state} onPick={state.pick} profile={{ roster: [source], instructions, setInstructions, setTitle }} />
        <output>{JSON.stringify({ role: state.role, instructions, title })}</output>
    </>
}

describe('RoleFields', () => {
    it('adds suggestions and custom labels, rejects duplicates and caps the selection at three', () => {
        render(<Form />)
        fireEvent.click(screen.getByText('Backend'))
        const input = screen.getByLabelText('Custom specialization')
        fireEvent.change(input, { target: { value: 'backend' } })
        expect(screen.getByText('Add')).toBeDisabled()
        fireEvent.change(input, { target: { value: 'Storage' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        fireEvent.click(screen.getByText('AI/ML'))
        expect(JSON.parse(screen.getByRole('status').textContent!).role.specializations).toEqual(['Backend', 'Storage', 'AI/ML'])
        expect(screen.queryByLabelText('Custom specialization')).toBeNull()
        fireEvent.click(screen.getByLabelText('Remove Backend'))
        expect(screen.getByLabelText('Custom specialization')).toBeInTheDocument()
    })

    it('adds a workflow once and keeps existing instructions', () => {
        render(<Form />)
        fireEvent.click(screen.getByText('Add skill to personality'))
        expect(screen.getByRole('status').textContent).toContain('Keep this.\\n\\nImplement a fix')
        expect(screen.getByText('Skill added')).toBeDisabled()
    })

    it('previews a template and makes an unpublished copy until explicitly shared', async () => {
        render(<Form />)
        fireEvent.click(screen.getByLabelText('Shared role templates'))
        fireEvent.click(await screen.findByRole('option', { name: /Iris/ }))
        expect(screen.getByRole('status')).toHaveTextContent('Keep this.')
        fireEvent.click(screen.getByText('Replace role, description and personality'))
        expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({
            role: { label: 'QA Lead', color: 'teal', specializations: ['Automation'] }, instructions: source.instructions, title: source.title,
        })
        fireEvent.click(screen.getByLabelText('Share as role template'))
        expect(JSON.parse(screen.getByRole('status').textContent!).role.template).toBe(true)
    })
})
