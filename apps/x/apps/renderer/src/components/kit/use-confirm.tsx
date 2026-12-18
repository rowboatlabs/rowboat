import { useCallback, useState } from 'react'
import { ConfirmDialog, type ConfirmOptions } from '@/components/kit/confirm-dialog'

// The kit's confirm for code that asks as it goes (2026-12-10, one confirm):
// window.confirm's place, in the app's own dialog. See kit/confirm-dialog.

/** Ask as you go: `await confirm(options)` is true for the answer and false for Cancel. Render `dialog` once. */
export function useConfirm() {
    const [asked, setAsked] = useState<{ options: ConfirmOptions; resolve: (yes: boolean) => void; open: boolean } | null>(null)
    const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => setAsked({ options, resolve, open: true })), [])
    const dialog = asked && (
        <ConfirmDialog {...asked.options} open={asked.open}
            onOpenChange={(open) => { if (!open) { asked.resolve(false); setAsked((now) => now && { ...now, open: false }) } }}
            onConfirm={() => asked.resolve(true)} />
    )
    return { confirm, dialog }
}
