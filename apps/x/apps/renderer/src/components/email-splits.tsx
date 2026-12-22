import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Building2, Pencil, Plus, Trash2, User } from 'lucide-react'
import { SPLIT_COLORS, type EmailSplit, type EmailSplitFilter, type SplitColor } from '@x/shared/src/email-splits.js'
import { Button, IconButton } from '@/components/kit/button'
import { Command, CommandItem, CommandList } from '@/components/kit/command'
import { Input } from '@/components/kit/input'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Switch } from '@/components/kit/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/kit/tabs'
import { Keys } from '@/components/keys'
import { CYCLED_VIEW_NAMES, splitIdOf, type InboxTab } from '@/lib/email-views'
import type { EmailLabelInfo } from '@/lib/email-labels'
import { cn } from '@/lib/utils'

// Custom split inboxes in the email view (2026-12-19, 18:00 IST email cycle,
// Custom Split Inboxes & Multi-Tab Triage): the tab bar over the thread list,
// the split editor and Manage splits, and the `m` picker. The rule that puts a
// thread in a split is shared (@x/shared email-splits); these only draw it.

const DOT: Record<SplitColor, string> = {
  muted: 'bg-muted-foreground', 'chart-1': 'bg-chart-1', 'chart-2': 'bg-chart-2',
  'chart-3': 'bg-chart-3', 'chart-4': 'bg-chart-4', 'chart-6': 'bg-chart-6',
}

export function SplitDot({ color, className }: { color: SplitColor; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-full', DOT[color], className)} />
}

/**
 * The tabs Tab walks and 1–9 pick, each with its unread count. Clicking one
 * selects it; the chosen tab is the list's view.
 */
export function SplitTabBar({ tabs, active, splits, unread, onSelect, onManage }: {
  tabs: InboxTab[]
  /** The view on screen; a view outside the tabs (Snoozed, Drafts…) leaves none chosen. */
  active: string
  splits: EmailSplit[]
  unread: Partial<Record<InboxTab, number>>
  onSelect: (tab: InboxTab) => void
  onManage: () => void
}) {
  const byId = useMemo(() => new Map(splits.map((s) => [s.id, s])), [splits])
  return (
    <div className="gmail-split-tabs flex items-center gap-1 pr-2" data-testid="email-split-tabs">
      <Tabs value={active} onValueChange={(value) => onSelect(value as InboxTab)} className="min-w-0 flex-1">
        <TabsList size="sm" aria-label="Split inbox" className="border-b-0">
          {tabs.map((tab, index) => {
            const splitId = splitIdOf(tab)
            const split = splitId ? byId.get(splitId) : undefined
            const name = split ? split.name : CYCLED_VIEW_NAMES[tab as keyof typeof CYCLED_VIEW_NAMES]
            const count = unread[tab] ?? 0
            return (
              <TabsTrigger
                key={tab}
                value={tab}
                title={index < 9 ? `${name} (${index + 1})` : name}
                icon={split ? <SplitDot color={split.color} /> : undefined}
                count={count > 0 ? count : undefined}
                // The list keys stay on the list: a tab clicked keeps no focus.
                onMouseUp={(event) => event.currentTarget.blur()}
              >
                {name}
              </TabsTrigger>
            )
          })}
        </TabsList>
      </Tabs>
      <IconButton label="New or manage splits" size="sm" variant="ghost" onClick={onManage}>
        <Plus size={15} />
      </IconButton>
    </div>
  )
}

const list = (text: string) => text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)

export type SplitDraft = Partial<EmailSplit> & { name: string; filter: EmailSplitFilter }

/**
 * Create or edit one split, or (with no draft) list every split to reorder,
 * turn off, edit or delete: Manage splits. Content unmounts on close, so each
 * open starts from what it was given.
 */
export function SplitsDialog({ open, onOpenChange, draft, splits, labels, onSave, onDelete, onReorder, onToggle }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A split to edit or create; null opens Manage splits. */
  draft: SplitDraft | null
  splits: EmailSplit[]
  labels: EmailLabelInfo[]
  /** Resolves true when saved. */
  onSave: (split: SplitDraft) => Promise<boolean>
  onDelete: (split: EmailSplit) => void
  onReorder: (ids: string[]) => void
  onToggle: (split: EmailSplit, enabled: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" aria-describedby={undefined} className="font-sans" onKeyDown={(event) => event.stopPropagation()}>
        <SplitsBody
          draft={draft} splits={splits} labels={labels} onSave={onSave} onDelete={onDelete}
          onReorder={onReorder} onToggle={onToggle} onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function SplitsBody({ draft, splits, labels, onSave, onDelete, onReorder, onToggle, onDone }: {
  draft: SplitDraft | null
  splits: EmailSplit[]
  labels: EmailLabelInfo[]
  onSave: (split: SplitDraft) => Promise<boolean>
  onDelete: (split: EmailSplit) => void
  onReorder: (ids: string[]) => void
  onToggle: (split: EmailSplit, enabled: boolean) => void
  onDone: () => void
}) {
  // Opened on a draft, saving closes; opened on Manage, it goes back to the list.
  const [editing, setEditing] = useState<SplitDraft | null>(draft)
  const fromManage = draft === null
  if (editing) {
    return (
      <SplitEditor
        draft={editing}
        labels={labels}
        onCancel={() => (fromManage ? setEditing(null) : onDone())}
        onSave={async (split) => {
          if (!(await onSave(split))) return
          if (fromManage) setEditing(null)
          else onDone()
        }}
      />
    )
  }
  const move = (index: number, dir: -1 | 1) => {
    const ids = splits.map((s) => s.id)
    const [id] = ids.splice(index, 1)
    ids.splice(index + dir, 0, id)
    onReorder(ids)
  }
  return (
    <div className="flex flex-col gap-3">
      <DialogTitle className="text-lg font-semibold">Splits</DialogTitle>
      <p className="text-sm text-muted-foreground">
        Each split is a tab after VIP. A thread goes to VIP first, then to the first split here that matches it.
      </p>
      {splits.length === 0 && <p className="text-sm text-muted-foreground">No splits yet.</p>}
      <ul className="flex flex-col gap-1" data-testid="email-splits-manage">
        {splits.map((split, index) => (
          <li key={split.id} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-accent">
            <SplitDot color={split.color} />
            <span className={cn('flex-1 truncate text-sm', !split.enabled && 'text-muted-foreground line-through')}>{split.name}</span>
            <span className="truncate text-xs text-muted-foreground">{describeFilter(split.filter, labels)}</span>
            <Switch checked={split.enabled} aria-label={`Show ${split.name}`} onCheckedChange={(on) => onToggle(split, on)} />
            <IconButton label="Move up" size="sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></IconButton>
            <IconButton label="Move down" size="sm" variant="ghost" disabled={index === splits.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></IconButton>
            <IconButton label={`Edit ${split.name}`} size="sm" variant="ghost" onClick={() => setEditing(split)}><Pencil size={14} /></IconButton>
            <IconButton label={`Delete ${split.name}`} size="sm" variant="ghost" onClick={() => onDelete(split)}><Trash2 size={14} /></IconButton>
          </li>
        ))}
      </ul>
      <div className="flex justify-between gap-2">
        <Button variant="outline" onClick={() => setEditing({ name: '', filter: { senders: [], keywords: [], categories: [] }, color: 'chart-1' })}>
          <Plus size={14} /> New split
        </Button>
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  )
}

function describeFilter(filter: EmailSplitFilter, labels: EmailLabelInfo[]): string {
  const parts = [
    ...filter.senders,
    ...filter.keywords.map((k) => `“${k}”`),
    ...filter.categories.map((c) => labels.find((l) => l.id === c)?.name ?? c),
  ]
  return parts.length > 3 ? `${parts.slice(0, 3).join(', ')} +${parts.length - 3}` : parts.join(', ')
}

function SplitEditor({ draft, labels, onCancel, onSave }: {
  draft: SplitDraft
  labels: EmailLabelInfo[]
  onCancel: () => void
  onSave: (split: SplitDraft) => Promise<void>
}) {
  const [name, setName] = useState(draft.name)
  const [senders, setSenders] = useState(draft.filter.senders.join(', '))
  const [keywords, setKeywords] = useState(draft.filter.keywords.join(', '))
  const [categories, setCategories] = useState<string[]>(draft.filter.categories)
  const [color, setColor] = useState<SplitColor>(draft.color ?? 'chart-1')
  const [saving, setSaving] = useState(false)
  const empty = list(senders).length === 0 && list(keywords).length === 0 && categories.length === 0
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="email-split-editor"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!name.trim() || empty) return
        setSaving(true)
        try {
          await onSave({ ...draft, name: name.trim(), color, filter: { senders: list(senders), keywords: list(keywords), categories } })
        } finally {
          setSaving(false)
        }
      }}
    >
      <DialogTitle className="text-lg font-semibold">{draft.id ? `Edit ${draft.name}` : 'New split'}</DialogTitle>
      <label className="flex flex-col gap-1 text-sm">
        Name
        <Input autoFocus value={name} maxLength={40} placeholder="Newsletters, Receipts, Team…" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        From (addresses or @domains, comma-separated)
        <Input value={senders} placeholder="@acme.com, ana@beta.io" onChange={(e) => setSenders(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Words in the subject or preview
        <Input value={keywords} placeholder="invoice, receipt" onChange={(e) => setKeywords(e.target.value)} />
      </label>
      {labels.length > 0 && (
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">Categories</legend>
          <div className="flex flex-wrap gap-1.5">
            {labels.map((label) => {
              const on = categories.includes(label.id)
              return (
                <Button key={label.id} type="button" size="xs" pill variant="outline" aria-pressed={on}
                  onClick={() => setCategories((prev) => (on ? prev.filter((c) => c !== label.id) : [...prev, label.id]))}>
                  {label.name}
                </Button>
              )
            })}
          </div>
        </fieldset>
      )}
      <fieldset className="flex items-center gap-2 text-sm">
        <legend className="sr-only">Color</legend>
        <span>Color</span>
        {SPLIT_COLORS.map((c, i) => (
          <IconButton key={c} label={`Color ${i + 1}`} size="sm" variant="ghost" round aria-pressed={color === c} onClick={() => setColor(c)}>
            <SplitDot color={c} className="size-3" />
          </IconButton>
        ))}
      </fieldset>
      <p className="text-xs text-muted-foreground">A thread joins the split when any of these match. VIPs stay in VIP.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={saving || !name.trim() || empty}>{saving ? 'Saving…' : 'Save split'}</Button>
      </div>
    </form>
  )
}

/**
 * The `m` picker: move the thread's sender into a split, or start a new split
 * for them or their domain. Number keys pick directly, as in the snooze picker.
 */
export function MoveToSplitPicker({ open, onOpenChange, sender, domain, splits, currentSplitId, onMove, onNew }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The sender's address. */
  sender: string
  /** Their domain, '' for a shared one (gmail.com), which gets no whole-domain row. */
  domain: string
  splits: EmailSplit[]
  /** The split the thread lists in now. */
  currentSplitId: string | null
  onMove: (splitId: string, scope: 'sender' | 'domain') => void
  onNew: (scope: 'sender' | 'domain') => void
}) {
  const [scope, setScope] = useState<'sender' | 'domain'>('sender')
  const choices = splits.filter((s) => s.enabled)
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (/^[1-9]$/.test(event.key) && Number(event.key) <= choices.length) {
      event.preventDefault()
      onMove(choices[Number(event.key) - 1].id, scope)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" aria-describedby={undefined} className="font-sans" onKeyDown={(event) => event.stopPropagation()}>
        <div className="flex flex-col gap-3" data-testid="email-move-to-split">
          <DialogTitle className="text-lg font-semibold">Move to split…</DialogTitle>
          {domain && (
            <div className="flex gap-1.5">
              <Button size="xs" pill variant="outline" aria-pressed={scope === 'sender'} onClick={() => setScope('sender')}><User size={12} /> {sender}</Button>
              <Button size="xs" pill variant="outline" aria-pressed={scope === 'domain'} onClick={() => setScope('domain')}><Building2 size={12} /> All of @{domain}</Button>
            </div>
          )}
          <Command tabIndex={0} label="Splits" onKeyDown={onKeyDown} className="h-auto bg-transparent outline-none">
            <CommandList>
              {choices.map((split, index) => (
                <CommandItem key={split.id} value={split.id} onSelect={() => onMove(split.id, scope)} className="h-9 gap-3 text-sm">
                  <SplitDot color={split.color} />
                  <span className="flex-1 truncate">{split.name}</span>
                  {split.id === currentSplitId && <span className="text-xs text-muted-foreground">here now</span>}
                  {index < 9 && <Keys keys={[String(index + 1)]} />}
                </CommandItem>
              ))}
              <CommandItem value="new" onSelect={() => onNew(scope)} className="h-9 gap-3 text-sm">
                <Plus className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">New split for {scope === 'domain' ? `@${domain}` : sender}…</span>
              </CommandItem>
            </CommandList>
          </Command>
        </div>
      </DialogContent>
    </Dialog>
  )
}
