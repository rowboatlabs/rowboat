import type { ComponentProps } from 'react'
import { X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { DialogContent as ShadcnDialogContent } from '@/components/ui/dialog'
import { IconButton } from '@/components/kit/button'
import { cn } from '@/lib/utils'
import { t } from '@/i18n'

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
//
// Its width is a size (2026-12-12, "controls" in rowboat): dialogs were sized
// about 20 ways (max-w-md, sm:max-w-[560px], w-[min(28rem,…)]…), so two dialogs
// of one kind differed by a few pixels. `size` is the one choice; className
// carries the rest. Under the sm breakpoint every size is the window less a margin.
//   sm 24rem   a picker or a short form: add people, rename, a shortcut
//   md 28rem   most dialogs: a form, a notice, an invite (the default)
//   lg 32rem   a richer form: an event, a task, an API key
//   xl 36rem   a form with a preview: a presentation, a background task
//   2xl 42rem  a list to choose from: the command palette, an agent's setup
//   3xl 48rem  a document or a diff
//   wide 53rem a workspace of its own: Settings, an import
//   screen     a diagram, the whole window less a margin
// A dialog's Cancel is an outline Button, as ConfirmDialog's is.
//
// Every dialog fits the window (2026-12-22, the email "?" sheet ran off the
// top and bottom and could not be scrolled): it is fixed and centred, so
// anything taller than the window was simply unreachable. Its height is capped
// at the window less a margin and it scrolls inside. A dialog with a pinned
// header lays itself out as a flex column with its own scrolling body
// (ShortcutSheetDialog); className overrides both (twMerge), as before.
const SIZE = {
    sm: 'sm:max-w-sm',
    md: 'sm:max-w-md',
    lg: 'sm:max-w-lg',
    xl: 'sm:max-w-xl',
    '2xl': 'sm:max-w-2xl',
    '3xl': 'sm:max-w-3xl',
    wide: 'sm:max-w-[53rem]',
    screen: 'h-[calc(100vh-4rem)] w-[calc(100vw-4rem)] max-w-none sm:max-w-none',
} as const
const VIEWPORT = 'max-h-[calc(100dvh-2rem)] overflow-y-auto'
export type DialogSize = keyof typeof SIZE

export function DialogContent({ showCloseButton = true, size = 'md', className, children, ...props }: ComponentProps<typeof ShadcnDialogContent> & { size?: DialogSize }) {
    return (
        <ShadcnDialogContent showCloseButton={false} data-size={size} className={cn(VIEWPORT, SIZE[size], className)} {...props}>
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close asChild>
                    <IconButton label={t('common.close')} className="absolute top-2.5 right-2.5">
                        <X />
                    </IconButton>
                </DialogPrimitive.Close>
            )}
        </ShadcnDialogContent>
    )
}
