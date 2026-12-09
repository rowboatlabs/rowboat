import type { ComponentProps } from 'react'
import { X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { DialogContent as ShadcnDialogContent } from '@/components/ui/dialog'
import { IconButton } from '@/components/kit/button'

// The parts of shadcn's dialog the app uses (DESIGN_LANGUAGE.md, "The kit").
export {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

// A dialog's close is the kit's IconButton (2026-12-08, "standardised
// components" in rowboat): the same hover, focus ring and size as every other
// icon button, where shadcn drew its own faded ×. Its icon sits where shadcn's did.
export function DialogContent({ showCloseButton = true, children, ...props }: ComponentProps<typeof ShadcnDialogContent>) {
    return (
        <ShadcnDialogContent showCloseButton={false} {...props}>
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close asChild>
                    <IconButton label="Close" className="absolute top-2.5 right-2.5">
                        <X />
                    </IconButton>
                </DialogPrimitive.Close>
            )}
        </ShadcnDialogContent>
    )
}
