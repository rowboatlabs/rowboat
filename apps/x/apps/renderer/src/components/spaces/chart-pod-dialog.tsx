import { useMemo, useState, type ReactNode } from 'react'
import { Loader2, Plus, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { MemberPicker } from '@/components/spaces/task-pickers'
import { applyChart, canHoldPosition, canManagePod } from '@/lib/spaces-chart'
import { memberLabel } from '@/lib/spaces-direct'
import { cn } from '@/lib/utils'

// A new pod, or an existing space put on the chart (2026-12-01, "pods, org
// charts and tasks"; harbor spec §5 Pods and the org chart). The quick way
// to make one team: its name, where it sits, what it is for, who leads it,
// the other positions, and whether its space is open. It is one batch
// (`applyChart`), all or none, so a refusal leaves nothing half made, and
// Harbor's own sentence is shown where the person is looking.
//
// A pod is a space: making one makes its space, and putting a space on the
// chart changes nothing in the space. Holders are picked from the members
// there are: people and team agents, never someone's personal agent.
//
// A row is a position once it has a title (2026-12-01, the UI pass after
// "i see some ui bugs around pod creation"). A row with a holder or a count
// and no title used to be left out of the batch without a word, so the pod
// was made without the member the form had just said would join: now the
// form names that row and does not send until it has a title or is removed.
// The buttons and whatever the form has to say stay in view under a body
// that scrolls, so a pod with many positions is still made from one screen.

type Chart = spaces.Chart
type Member = spaces.Member

/** Where a new pod sits when it is under no pod. */
const TOP = 'top'
/** One position's row: its title, who holds it, how many, and the button that removes it. The headings above sit on the same columns. */
const ROW = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.5rem_1.75rem] items-center gap-2'

interface Row {
    key: number
    title: string
    holder: string | undefined
    count: number
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">{label}</label>
            {children}
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
    )
}

/**
 * The batch a filled form is: the pod with its lead, then its other
 * positions. Several of one title go as a count, which Harbor takes only for
 * open ones; a row with a holder is one position. A row with no title is no
 * position: the form does not send while such a row names a holder or a count.
 */
export function podFormOps(form: {
    adopt?: string
    name: string
    visibility: spaces.Pod['visibility']
    purpose: string
    parent: string | undefined
    lead: { title: string; holder: string | undefined }
    rows: ReadonlyArray<Pick<Row, 'title' | 'holder' | 'count'>>
}): { ops: spaces.ChartOp[]; ref: string } {
    const ref = form.adopt ?? 'new:pod'
    const purpose = form.purpose.trim()
    const shared = {
        ...(purpose ? { purpose } : {}),
        ...(form.parent ? { parent: form.parent } : {}),
        lead: { title: form.lead.title.trim() || 'Lead', ...(form.lead.holder ? { holder: form.lead.holder } : {}) },
    }
    const ops: spaces.ChartOp[] = [form.adopt
        ? { op: 'adopt_space', spaceId: form.adopt, ...shared }
        : { op: 'create_pod', ref: 'new:pod', name: form.name.trim(), visibility: form.visibility, ...shared }]
    for (const row of form.rows) {
        const title = row.title.trim()
        if (!title) continue
        ops.push({ op: 'create_position', pod: ref, title, ...(row.holder ? { holder: row.holder } : row.count > 1 ? { count: row.count } : {}) })
    }
    return { ops, ref }
}

export function PodDialog({ orgId, chart, members, selfMemberId, selfIsAdmin, adopt, parent: initialParent, onClose, onDone }: {
    orgId: string
    chart: Chart
    /** Everyone in the org: who can be given a position is worked out here. */
    members: readonly Member[]
    selfMemberId: string | undefined
    selfIsAdmin: boolean
    /** An existing space to put on the chart, in place of making one. */
    adopt?: Pick<spaces.Space, 'id' | 'name' | 'visibility'>
    /** The pod it opens under. */
    parent?: string
    onClose: () => void
    /** The pod is on the chart: its space id, to land in. */
    onDone: (spaceId: string) => void
}) {
    const self = useMemo(() => ({ memberId: selfMemberId, admin: selfIsAdmin }), [selfMemberId, selfIsAdmin])
    // A pod goes under a pod this member manages; the top of the chart is an admin's (harbor policy.ts canPlaceAtTop).
    const parents = useMemo(() => chart.pods.filter((p) => !p.archived && p.spaceId !== adopt?.id && canManagePod(chart, p.spaceId, self)).sort((a, b) => a.name.localeCompare(b.name)), [chart, self, adopt?.id])
    const holders = useMemo(() => members.filter(canHoldPosition), [members])
    const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members])

    const [name, setName] = useState('')
    const [parent, setParent] = useState<string>(() => (initialParent && parents.some((p) => p.spaceId === initialParent) ? initialParent : selfIsAdmin ? TOP : parents[0]?.spaceId ?? TOP))
    const [purpose, setPurpose] = useState('')
    const [leadTitle, setLeadTitle] = useState('Lead')
    const [leadHolder, setLeadHolder] = useState<string | undefined>(selfMemberId)
    const [rows, setRows] = useState<Row[]>([])
    const [visibility, setVisibility] = useState<spaces.Pod['visibility']>('open')
    const [busy, setBusy] = useState(false)
    const [refused, setRefused] = useState<string | null>(null)
    const nextKey = useMemo(() => ({ n: 0 }), [])

    const top = parent === TOP
    // The chain of who reports to whom ends at a person (harbor spec §5): the app can see this one before Harbor says it.
    const leadKind = leadHolder ? byId.get(leadHolder)?.kind : undefined
    const topNeedsPerson = top && (leadHolder === undefined || leadKind === 'agent')
    // A member holds one position in a pod.
    const taken = [leadHolder, ...rows.map((r) => r.holder)].filter((id): id is string => id !== undefined)
    const twice = taken.find((id, at) => taken.indexOf(id) !== at)
    const nameOf = (id: string): string => (byId.get(id) ? memberLabel(byId.get(id)!) : id)
    // A row someone filled in and did not name: said here, never dropped from the batch.
    const untitled = rows.find((r) => !r.title.trim() && (r.holder !== undefined || r.count > 1))
    const problem = topNeedsPerson ? 'The lead of a top-level pod must be a person: pick one, or put this pod under another.'
        : twice ? `${nameOf(twice)} is picked twice: a member holds one position in a pod.`
        : !selfIsAdmin && top ? 'Only an admin can make a top-level pod: pick the pod this one goes under.'
        : untitled ? `${untitled.holder ? `${nameOf(untitled.holder)}’s position` : `The row of ${untitled.count} open positions`} needs a title: type one, or remove the row.`
        : null
    const canSubmit = (adopt !== undefined || name.trim().length > 0) && !problem && !busy

    const others = [...new Set(taken)].filter((id) => id !== selfMemberId)
    const told = others.map(nameOf)
    // Being given a position starts no agent's turn (2026-12-01, Arjun: the DRI assigns and wakes the agents): said here, where an agent is being picked.
    const agentsPicked = others.filter((id) => byId.get(id)?.kind === 'agent').length
    const label = adopt ? `#${adopt.name}` : name.trim() ? `#${name.trim()}` : 'the pod’s space'
    const tell = told.length === 0 ? null
        : `${told.length <= 3 ? told.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${told.length} members`} will ${adopt ? 'be added to' : 'join'} ${label}, and one message there names ${told.length === 1 ? 'their position' : 'their positions'}.`
            + (agentsPicked > 0 ? ` ${agentsPicked === 1 ? 'An agent is' : 'Agents are'} not started by it: give ${agentsPicked === 1 ? 'it' : 'them'} a task or mention ${agentsPicked === 1 ? 'it' : 'them'}.` : '')

    const setRow = (key: number, patch: Partial<Row>): void => setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    const addRow = (): void => setRows((list) => [...list, { key: nextKey.n++, title: '', holder: undefined, count: 1 }])

    const submit = async (): Promise<void> => {
        if (!canSubmit) return
        setBusy(true)
        setRefused(null)
        const { ops, ref } = podFormOps({ ...(adopt ? { adopt: adopt.id } : {}), name, visibility, purpose, parent: top ? undefined : parent, lead: { title: leadTitle, holder: leadHolder }, rows })
        try {
            const applied = await applyChart(orgId, ops)
            onDone(adopt?.id ?? applied.created.pods[ref] ?? '')
            onClose()
        } catch (err) {
            // Harbor's own words: who may, what a chart must stay, a name it will not take.
            setRefused(err instanceof Error ? err.message : 'Could not change the org chart')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-xl">
                <DialogHeader className="shrink-0 border-b border-border px-6 pb-4 pt-6">
                    <DialogTitle>{adopt ? `Put #${adopt.name} on the org chart` : 'New pod'}</DialogTitle>
                    <DialogDescription>
                        {adopt
                            ? 'The space becomes a pod: it gets a place on the chart, a lead and positions. Its messages, files and members stay as they are.'
                            : 'A pod is a team with its own space: a lead, and the positions under it.'}
                    </DialogDescription>
                </DialogHeader>
                <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <div data-pod-form-body className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            {!adopt && (
                                <Field label="Name" htmlFor="pod-name">
                                    <Input id="pod-name" autoFocus value={name} maxLength={128} placeholder="Pod name" className="h-9 text-sm" onChange={(e) => { setName(e.target.value); setRefused(null) }} />
                                </Field>
                            )}
                            <Field label="Under">
                                <Select value={parent} onValueChange={(value) => { setParent(value); setRefused(null) }}>
                                    <SelectTrigger aria-label="Under" className="h-9 w-full text-sm"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        {(selfIsAdmin || parents.length === 0) && <SelectItem value={TOP}>Top of the chart</SelectItem>}
                                        {parents.map((p) => <SelectItem key={p.spaceId} value={p.spaceId}>#{p.name}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                            </Field>
                        </div>

                        <Field label="What it is for" htmlFor="pod-purpose">
                            <Textarea id="pod-purpose" value={purpose} maxLength={1000} rows={2} placeholder="What this pod owns, in a line or two" className="text-sm" onChange={(e) => setPurpose(e.target.value)} />
                        </Field>

                        <fieldset className="flex flex-col gap-2">
                            <legend className="mb-1 text-xs font-medium text-muted-foreground">Positions</legend>
                            <p className="-mt-1 text-xs text-muted-foreground">The jobs in this pod. A position left open is filled later, from the chart.</p>
                            {/* What each column is: the fields carry the same names for a screen reader. */}
                            <div aria-hidden="true" className={cn(ROW, 'text-[11px] text-muted-foreground')}>
                                <span>Title</span><span>Who holds it</span><span>{rows.length > 0 ? 'How many' : ''}</span><span />
                            </div>
                            <div role="group" aria-label="Lead position" className={ROW}>
                                <Input aria-label="Lead title" value={leadTitle} maxLength={120} placeholder="Lead" className="h-8 text-sm" onChange={(e) => setLeadTitle(e.target.value)} />
                                <MemberPicker orgId={orgId} members={holders} value={leadHolder} onChange={(id) => { setLeadHolder(id); setRefused(null) }} label="Lead holder" placeholder="Open" clearLabel="Open: no one yet" searchLabel="Search people and agents" className="w-full" />
                                <span className="text-xs text-muted-foreground">The lead</span>
                                <span />
                            </div>
                            {rows.map((row, at) => (
                                <div key={row.key} role="group" aria-label={`Position ${at + 2}`} className={ROW}>
                                    <Input aria-label="Title" autoFocus value={row.title} maxLength={120} placeholder="Position title" aria-invalid={row === untitled || undefined} className="h-8 text-sm" onChange={(e) => setRow(row.key, { title: e.target.value })} />
                                    <MemberPicker orgId={orgId} members={holders} value={row.holder} onChange={(id) => { setRow(row.key, { holder: id, ...(id ? { count: 1 } : {}) }); setRefused(null) }} label="Holder" placeholder="Open" clearLabel="Open: no one yet" searchLabel="Search people and agents" className="w-full" />
                                    {/* Several at once are open ones: Harbor fills positions one by one. */}
                                    <Input aria-label="How many" type="number" min={1} max={50} value={row.count} disabled={row.holder !== undefined} title={row.holder ? 'One position for one holder' : 'How many open positions with this title'}
                                        className="h-8 text-sm tabular-nums" onChange={(e) => setRow(row.key, { count: Math.min(50, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />
                                    <button type="button" aria-label={`Remove position ${at + 2}`} onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}
                                        className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3.5" /></button>
                                </div>
                            ))}
                            <Button type="button" variant="ghost" size="xs" className="self-start text-muted-foreground" onClick={addRow}><Plus className="size-3" />Add a position</Button>
                        </fieldset>

                        {!adopt && (
                            <fieldset className="flex flex-col gap-2" disabled={busy}>
                                <legend className="mb-1 text-xs font-medium text-muted-foreground">Its space</legend>
                                <label className="flex items-start gap-2 text-sm"><input type="radio" name="pod-visibility" className="mt-1" checked={visibility === 'open'} onChange={() => setVisibility('open')} /><span>Open<span className="block text-xs text-muted-foreground">Anyone in the team can read it and join, and sees the pod on their chart.</span></span></label>
                                <label className="flex items-start gap-2 text-sm"><input type="radio" name="pod-visibility" className="mt-1" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>Private<span className="block text-xs text-muted-foreground">Only its members read it, and only they see the pod on the chart.</span></span></label>
                            </fieldset>
                        )}
                    </div>

                    {/* Out of the scrolling body: what stops the form, and the buttons, are read without scrolling for them. */}
                    <div className="flex shrink-0 flex-col gap-3 border-t border-border px-6 py-4">
                        {refused && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere]">{refused}</p>}
                        {!refused && problem && <p data-pod-problem className="text-xs text-[var(--stream-you-ink)]">{problem}</p>}
                        {!refused && !problem && tell && <p className="text-xs text-muted-foreground">{tell}</p>}

                        <DialogFooter className="gap-2">
                            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={!canSubmit}>
                                {busy && <Loader2 className="size-3.5 animate-spin" />}{adopt ? 'Put on the chart' : 'Create pod'}
                            </Button>
                        </DialogFooter>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
