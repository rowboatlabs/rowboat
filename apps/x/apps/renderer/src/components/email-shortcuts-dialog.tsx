import { useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Keys } from '@/components/keys'
import { SectionTitle } from '@/components/kit/page'
import { SearchField } from '@/components/kit/search-field'
import { isMac } from '@/lib/shortcuts'
import { emailShortcuts, filterEmailShortcuts, SHORTCUT_CATEGORIES, type SheetShortcut } from '@/lib/email-shortcuts'

// One shortcut line: `keys` render as adjacent chips (a chord or a two-key
// sequence); `alt` is an equivalent alternative shown after "or".
function ShortcutRow({ shortcut }: { shortcut: SheetShortcut }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1" data-shortcut={shortcut.id}>
      <span className="text-base text-muted-foreground">{shortcut.label}</span>
      <span className="flex shrink-0 items-center gap-1">
        <Keys keys={shortcut.keys} />
        {shortcut.alt && (
          <>
            <span className="px-0.5 text-sm text-muted-foreground">or</span>
            <Keys keys={shortcut.alt} />
          </>
        )}
      </span>
    </div>
  )
}

// The "?" cheat sheet (2026-12-18, rebuilt from a static list): the shortcuts
// from lib/email-shortcuts by category, with a filter that takes focus on open.
// Esc clears a filter first and closes only once it is empty.
export function EmailShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const all = useMemo(() => emailShortcuts(isMac), [])
  return (
    <ShortcutSheetDialog
      open={open}
      onOpenChange={onOpenChange}
      shortcuts={all}
      categories={SHORTCUT_CATEGORIES}
      placeholder="Filter by action or key (snooze, h, g s)…"
    />
  )
}

// The sheet itself, for any view's shortcuts (2026-12-22: the to-do list's
// "?" shares it, components/todo-view). It is a flex column, its height capped at
// the window by the kit's DialogContent (2026-12-22): the title and the filter stay put and only the list
// scrolls, so a long sheet never runs off-screen, as it did with no way to
// scroll to its end.
export function ShortcutSheetDialog({ open, onOpenChange, shortcuts: all, categories, placeholder, onCloseAutoFocus, paletteRuns = true }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  shortcuts: SheetShortcut[]
  categories: readonly string[]
  placeholder: string
  /** Where the focus goes on close, for a sheet opened by a key rather than a trigger (Spaces, 2026-12-26). */
  onCloseAutoFocus?: (event: Event) => void
  /** Whether the view's ⌘K palette runs these shortcuts by name (email, to-do). In Spaces ⌘K is search (2026-12-26). */
  paletteRuns?: boolean
}) {
  const [query, setQuery] = useState('')
  const shown = useMemo(() => filterEmailShortcuts(all, query), [all, query])

  const change = (next: boolean) => {
    if (!next) setQuery('')
    onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        size="xl"
        aria-describedby={undefined}
        // It is modal (focus trapped, the page behind inert); say so (2026-12-26).
        aria-modal="true"
        className="flex flex-col overflow-hidden font-sans"
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (!query) return
          event.preventDefault()
          setQuery('')
        }}
      >
        <DialogTitle className="text-lg font-semibold">Keyboard shortcuts</DialogTitle>
        {/* The first focusable element, so the dialog focuses it on open. Its
        own Escape clears a query and stops there; on an empty one it goes on
        to the dialog, which closes. */}
        <SearchField
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery('')}
          placeholder={placeholder}
          aria-label="Filter shortcuts"
        />
        <div data-testid="shortcut-sheet-body" className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6">
          {shown.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No shortcut matches “{query}”.</p>
          ) : (
            <div className="grid grid-cols-1 gap-x-10 gap-y-5 sm:grid-cols-2">
              {categories.map((category) => {
                const inCategory = shown.filter((s) => s.category === category)
                if (inCategory.length === 0) return null
                const list = inCategory.filter((s) => !s.inComposer)
                const composer = inCategory.filter((s) => s.inComposer)
                return (
                  <section key={category} aria-label={category}>
                    <SectionTitle as="h3" size="label" className="mb-1.5">{category}</SectionTitle>
                    {list.map((s) => <ShortcutRow key={s.id} shortcut={s} />)}
                    {composer.length > 0 && (
                      <>
                        <div className="mt-2 mb-0.5 text-xs text-ink-faint">In the composer</div>
                        {composer.map((s) => <ShortcutRow key={s.id} shortcut={s} />)}
                      </>
                    )}
                  </section>
                )
              })}
            </div>
          )}
        </div>
        {paletteRuns && (
          <p className="text-xs text-muted-foreground">
            <Keys keys={[isMac ? '⌘' : 'Ctrl', 'K']} className="mr-1 align-middle" /> runs any of these by name.
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
