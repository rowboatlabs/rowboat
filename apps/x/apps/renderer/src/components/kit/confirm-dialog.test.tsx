import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ConfirmDialog } from './confirm-dialog'
import { useConfirm } from './use-confirm'

// The kit's one confirm (2026-12-10): Cancel first, the answer a verb, busy while
// its work runs, a failure said on the dialog, a name to type before a deletion.
afterEach(cleanup)

function Harness({ onConfirm, typeToConfirm }: { onConfirm: () => void | Promise<unknown>; typeToConfirm?: string }) {
    const [open, setOpen] = useState(true)
    return <ConfirmDialog open={open} onOpenChange={setOpen} onConfirm={onConfirm} title="Delete this message?"
        description="It cannot be brought back." confirmLabel="Delete" destructive {...(typeToConfirm ? { typeToConfirm } : {})} />
}

describe('ConfirmDialog', () => {
    it('asks, starts on Cancel, and acts only on its answer', () => {
        const onConfirm = vi.fn()
        render(<Harness onConfirm={onConfirm} />)
        const dialog = screen.getByRole('alertdialog', { name: 'Delete this message?' })
        expect(dialog).toHaveTextContent('It cannot be brought back.')
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
        expect(onConfirm).not.toHaveBeenCalled()
        expect(screen.queryByRole('alertdialog')).toBeNull()
    })

    it('stays open and busy while its work runs, then closes', async () => {
        let finish!: () => void
        const onConfirm = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
        render(<Harness onConfirm={onConfirm} />)
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
        expect(screen.getByRole('alertdialog')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
        await act(async () => { finish() })
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    })

    it('says a failure on itself and stays open to try again', async () => {
        const onConfirm = vi.fn().mockRejectedValueOnce(new Error('The server is down.')).mockResolvedValueOnce(undefined)
        render(<Harness onConfirm={onConfirm} />)
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('The server is down.')
        expect(screen.getByRole('alertdialog')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
        expect(onConfirm).toHaveBeenCalledTimes(2)
    })

    it('offers the answer only once the name is typed', () => {
        const onConfirm = vi.fn()
        render(<Harness onConfirm={onConfirm} typeToConfirm="launch" />)
        const answer = screen.getByRole('button', { name: 'Delete' })
        expect(answer).toBeDisabled()
        fireEvent.change(screen.getByRole('textbox', { name: 'Type launch to confirm' }), { target: { value: 'launch' } })
        expect(answer).toBeEnabled()
        fireEvent.click(answer)
        expect(onConfirm).toHaveBeenCalledTimes(1)
    })
})

describe('useConfirm', () => {
    function Asker({ onAnswer }: { onAnswer: (yes: boolean) => void }) {
        const { confirm, dialog } = useConfirm()
        return <>
            <button type="button" onClick={() => void confirm({ title: 'End this poll?', confirmLabel: 'End poll' }).then(onAnswer)}>Ask</button>
            {dialog}
        </>
    }

    it('answers true for the answer and false for Cancel', async () => {
        const onAnswer = vi.fn()
        render(<Asker onAnswer={onAnswer} />)
        fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
        fireEvent.click(screen.getByRole('button', { name: 'End poll' }))
        await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith(true))
        fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith(false))
    })
})
