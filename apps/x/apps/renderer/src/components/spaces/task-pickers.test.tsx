import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MemberPicker, TaskRefPicker } from './task-pickers'
import { members, task } from './task-fixtures.test-util'

// The pickers are the kit's Command (2026-12-08): the keyboard moves through
// them and picks, as in every other picker; a click still does.
afterEach(cleanup)

const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k })

describe('the member picker', () => {
    it('picks with the arrow keys and Enter, from the search field', () => {
        const onChange = vi.fn()
        render(<MemberPicker orgId="org" members={members} value={undefined} onChange={onChange} label="Assignee" placeholder="Unassigned" clearLabel="Unassigned" />)
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        expect(screen.getByRole('combobox')).toHaveFocus()
        key('ArrowDown')
        key('Enter')
        // "Unassigned" is first and active; one down is the first member.
        expect(onChange).toHaveBeenCalledWith(members[0]!.id)
    })

    it('narrows to what is typed, and says when no one matches', () => {
        render(<MemberPicker orgId="org" members={members} value={undefined} onChange={() => {}} label="Assignee" placeholder="Unassigned" clearLabel="Unassigned" />)
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'nobody-by-this-name' } })
        expect(screen.queryAllByRole('option')).toHaveLength(0)
        expect(screen.getByText('No one matches.')).toBeInTheDocument()
    })

    it('marks who is chosen, and closes on Escape', () => {
        const chosen = members[0]!
        render(<MemberPicker orgId="org" members={members} value={chosen.id} onChange={() => {}} label="Assignee" placeholder="Unassigned" clearLabel="Unassigned" />)
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        expect(screen.getAllByRole('option').find((o) => o.getAttribute('aria-checked') === 'true')).toHaveTextContent(chosen.displayName)
        key('Escape')
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    })
})

describe('the task picker', () => {
    it('adds several with Enter and stays open, when it takes more than one', () => {
        const onChange = vi.fn()
        const tasks = [task({ id: 't1', title: 'Ship 1.3' }), task({ id: 't2', title: 'Fix the build' })]
        render(<TaskRefPicker tasks={tasks} refs={[]} value={[]} onChange={onChange} multiple label="Waits on" addLabel="Add a task" />)
        fireEvent.click(screen.getByRole('button', { name: 'Add a task' }))
        key('Enter')
        expect(onChange).toHaveBeenLastCalledWith([{ spaceId: tasks[0]!.spaceId, taskId: 't1' }])
        expect(screen.getByRole('combobox')).toBeInTheDocument()
    })
})
