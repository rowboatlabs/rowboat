import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/kit/command'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Keys } from '@/components/keys'
import type { EmailCommand, EmailCommandGroup } from '@/lib/email-commands'

const GROUP_ORDER: EmailCommandGroup[] = ['Triage', 'Reply', 'Read', 'Compose', 'Go to', 'Splits', 'Search', 'Help']

// The email view's Mod+K palette (2026-12-18): every email action by name,
// fuzzy-searched by the kit's Command, each with the keys that do it. Which
// commands apply, and what running one does, is lib/email-commands.
export function EmailCommandPalette(props: {
  commands: EmailCommand[] | null
  returnFocus?: HTMLElement | null
  onOpenChange: (open: boolean) => void
  onRun: (command: EmailCommand) => void
}) {
  return <KeyCommandPalette {...props} groups={GROUP_ORDER} title="Email commands" />
}

/** A command the palette lists: its keys as a badge, run by the view. */
export interface PaletteKeyCommand<G extends string = string> {
  id: string
  group: G
  label: string
  keywords?: string[]
  badge: string[]
}

// The palette itself, for any view's commands (2026-12-22: the to-do list's
// Mod+K shares it, lib/todo-commands).
export function KeyCommandPalette<C extends PaletteKeyCommand>({ commands, groups, title, returnFocus, onOpenChange, onRun }: {
  /** The commands that apply now; null when closed. */
  commands: C[] | null
  /** The groups in the order they show. */
  groups: readonly C['group'][]
  /** For screen readers. */
  title: string
  /** Where focus was when Mod+K opened this; it goes back there on close. */
  returnFocus?: HTMLElement | null
  onOpenChange: (open: boolean) => void
  onRun: (command: C) => void
}) {
  return (
    <Dialog open={commands !== null} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        aria-describedby={undefined}
        showCloseButton={false}
        className="gap-0 overflow-hidden p-0 font-sans"
        // The composer around this dialog takes Mod+Enter and friends; keys stay here.
        onKeyDown={(event) => event.stopPropagation()}
        // Radix's own return lands on the page body here (the field that had
        // focus, e.g. search, is not one it tracked), so give it back by hand.
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.isConnected) return
          event.preventDefault()
          returnFocus.focus()
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {commands && (
          <Command className="h-auto bg-transparent">
            {/* No autoFocus: the dialog focuses this first, and so remembers what had
            focus before and gives it back on close (autoFocus ran first and hid it). */}
            <CommandInput placeholder="Type a command…" />
            <CommandList className="max-h-[min(420px,60vh)] pb-1">
              <CommandEmpty>No command matches.</CommandEmpty>
              {groups.map((group) => {
                const inGroup = commands.filter((c) => c.group === group)
                if (inGroup.length === 0) return null
                return (
                  <CommandGroup key={group} heading={group}>
                    {inGroup.map((command) => (
                      <CommandItem
                        key={command.id}
                        value={command.label}
                        keywords={command.keywords}
                        onSelect={() => onRun(command)}
                        className="gap-3 text-sm"
                      >
                        <span className="flex-1 truncate">{command.label}</span>
                        {command.badge.length > 0 && <Keys keys={command.badge} />}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )
              })}
            </CommandList>
          </Command>
        )}
      </DialogContent>
    </Dialog>
  )
}
