import type { ComponentProps } from 'react'
import { AlertDialog as AlertDialogPrimitive } from 'radix-ui'
import { Button } from '@/components/kit/button'

// The parts of shadcn's alert dialog the app uses (DESIGN_LANGUAGE.md, "The kit").
export {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'

type ButtonLook = Pick<ComponentProps<typeof Button>, 'variant' | 'size'>

// A confirm's answers are the kit's Buttons (2026-12-10): the same looks and
// focus ring as every other button, where shadcn's drew a destructive dimmed in
// the dark theme and screens restyled it by hand, one with a colour the theme
// never defined. `variant="destructive"` for an act that can't be undone.
export function AlertDialogAction({ variant = 'default', size, ...props }: ComponentProps<typeof AlertDialogPrimitive.Action> & ButtonLook) {
    return (
        <AlertDialogPrimitive.Action asChild>
            <Button data-slot="alert-dialog-action" variant={variant} size={size} {...props} />
        </AlertDialogPrimitive.Action>
    )
}

export function AlertDialogCancel({ variant = 'outline', size, ...props }: ComponentProps<typeof AlertDialogPrimitive.Cancel> & ButtonLook) {
    return (
        <AlertDialogPrimitive.Cancel asChild>
            <Button data-slot="alert-dialog-cancel" variant={variant} size={size} {...props} />
        </AlertDialogPrimitive.Cancel>
    )
}
