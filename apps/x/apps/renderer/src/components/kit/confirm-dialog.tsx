import { useState, type ComponentProps, type ReactNode } from 'react'
import { AlertDialog as AlertDialogPrimitive } from 'radix-ui'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Spinner } from '@/components/kit/page'
import { reasonOf } from '@/lib/say-failed'
import { useI18n } from '@/i18n'

// One confirm (2026-12-10, "behaviour" in rowboat, part 1): the app asked "are
// you sure?" five ways. The kit's AlertDialog composed by hand in 15 files, its
// buttons in different orders and colours; a plain Dialog; a button that turned
// red and acted on a second click; an inline Delete / Cancel swap; and 13
// window.confirm pop-ups, deleting a message among them, which look like the
// operating system's and not the app's.
//
//   ConfirmDialog  the question, what happens, Cancel and the answer. Focus starts
//                  on Cancel. `destructive` draws the answer red; `typeToConfirm`
//                  asks for a name before a deletion nothing brings back. An
//                  answer that returns a promise keeps the dialog open, busy, until
//                  it settles: it closes when the work is done, and says why on the
//                  dialog itself when the work fails.
//   useConfirm     (kit/use-confirm) the same, for code that asks as it goes:
//                      const { confirm, dialog } = useConfirm()
//                      if (!(await confirm({ title: 'Delete this message?', … }))) return
//                  and `dialog` rendered once.

export type ConfirmOptions = {
    /** The question: "Delete this message?" */
    title: ReactNode
    /** What happens, and whether it can be undone. */
    description?: ReactNode
    /** More to read or choose before answering. */
    children?: ReactNode
    /** The answer, a verb: "Delete", "Discard draft". */
    confirmLabel: string
    cancelLabel?: string
    /** The answer removes or ends something: drawn red. */
    destructive?: boolean
    /** A name to type before the answer is offered. */
    typeToConfirm?: string
}

export function ConfirmDialog({ open, onOpenChange, onConfirm, onCloseAutoFocus, title, description, children, confirmLabel, cancelLabel, destructive = false, typeToConfirm }: ConfirmOptions & {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The answer. A promise keeps the dialog open and busy; a rejection is shown on it. */
    onConfirm: () => void | Promise<unknown>
    onCloseAutoFocus?: ComponentProps<typeof AlertDialogContent>['onCloseAutoFocus']
}) {
    const [busy, setBusy] = useState(false)
    const { t } = useI18n()
    const resolvedCancelLabel = cancelLabel ?? t('common.cancel')
    const [typed, setTyped] = useState('')
    const [failed, setFailed] = useState<string | null>(null)
    const ready = typeToConfirm === undefined || typed.trim() === typeToConfirm
    const close = () => { setTyped(''); setFailed(null); onOpenChange(false) }
    const change = (next: boolean) => {
        if (busy) return
        if (next) onOpenChange(true)
        else close()
    }
    const answer = async () => {
        if (busy || !ready) return
        const result = onConfirm()
        if (!result || typeof (result as Promise<unknown>).then !== 'function') { close(); return }
        setBusy(true)
        setFailed(null)
        try {
            await result
            setBusy(false)
            close()
        } catch (err) {
            setBusy(false)
            setFailed(reasonOf(err) || t('common.actionFailedRetry'))
        }
    }
    return (
        <AlertDialog open={open} onOpenChange={change}>
            <AlertDialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
                </AlertDialogHeader>
                {children}
                {typeToConfirm !== undefined && (
                    <Input autoFocus value={typed} placeholder={typeToConfirm} aria-label={t('common.typeToConfirm', { value: typeToConfirm })} autoComplete="off" disabled={busy}
                        onChange={(event) => setTyped(event.target.value)}
                        onKeyDown={(event) => { if (event.key === 'Enter' && ready) { event.preventDefault(); void answer() } }} />
                )}
                {failed && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{failed}</p>}
                <AlertDialogFooter>
                    <AlertDialogPrimitive.Cancel asChild>
                        <Button variant="outline" disabled={busy}>{resolvedCancelLabel}</Button>
                    </AlertDialogPrimitive.Cancel>
                    <Button variant={destructive ? 'destructive' : 'default'} disabled={busy || !ready} onClick={() => void answer()}>
                        {busy && <Spinner />}{confirmLabel}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
