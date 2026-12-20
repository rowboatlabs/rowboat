import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HuddleMessageCard } from './huddle-message'

afterEach(cleanup)
const names = new Map([['A1', 'Atlas']])

describe('a huddle’s message cards', () => {
    it('shows the summary in its parts', () => {
        render(<HuddleMessageCard memberNames={names} card={{ kind: 'recap', recap: { agentName: 'Atlas', sections: [{ label: 'Done', lines: ['Shipped it.'] }, { label: 'Asked for', lines: ['This.', 'That.'] }] } }} />)
        expect(screen.getByRole('heading', { name: 'Huddle with Atlas' })).toBeInTheDocument()
        expect(screen.getAllByRole('term').map((t) => t.textContent)).toEqual(['Done', 'Asked for'])
        expect(screen.getByText('That.')).toBeInTheDocument()
    })

    // Three at most, however many were on the call (2026-12-20).
    it('shows the orb of each agent in a group, up to three', () => {
        const group = (agentName: string) => <HuddleMessageCard memberNames={new Map([['A1', 'Atlas'], ['A2', 'Nova'], ['A3', 'Sparta'], ['A4', 'Scout']])} card={{ kind: 'recap', recap: { agentName, sections: [] } }} />
        const orbs = (root: HTMLElement) => root.querySelectorAll('.ring-card').length
        const two = render(group('Atlas and Nova'))
        expect(orbs(two.container)).toBe(2)
        two.unmount()
        expect(orbs(render(group('Atlas, Nova, Sparta and Scout')).container)).toBe(3)
        expect(screen.getByRole('heading', { name: 'Huddle with Atlas, Nova, Sparta and Scout' })).toBeInTheDocument()
    })

    it('shows the question, and what was said before it when asked', () => {
        render(<HuddleMessageCard memberNames={names} card={{ kind: 'question', question: { agentId: 'A1', question: 'Is it throttled?', said: [{ who: 'agent', text: 'Always?' }] } }} />)
        expect(screen.getByText('Is it throttled?')).toBeInTheDocument()
        expect(screen.queryByText('Always?', { exact: false })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Show what was said before it' }))
        expect(screen.getByText('Always?', { exact: false })).toHaveTextContent('AtlasAlways?')
    })
})
