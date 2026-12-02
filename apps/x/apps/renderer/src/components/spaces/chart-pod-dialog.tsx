import { useMemo, useState, type ReactNode } from 'react'
import { Loader2, Plus, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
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
// A pod has a channel, a space where its holders talk and its tasks and
// manuals are (2026-12-02, Arjun: "by default each pod is a separate
// autonomous channel, but the user can change that so pods share the same
// channel"). The form asks which: its own autonomous channel, the default;
// a channel it shares, a space the member is in or another pod's; or its own
// regular one. Whether its own is open or private is asked only of its own:
// a shared one is the space's. Who runs an autonomous channel is the
// space's setting, not the pod's: Harbor makes the lead its DRI when an
// agent leads it, and Who runs it in the space's settings changes that.
// Putting a space on the chart changes nothing in the space. Holders are
// picked from the members there are: people and team agents, never
// someone's personal agent.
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

/** Where a new pod's channel is: its own, autonomous or regular, or a space it shares. */
export type PodChannel = { kind: 'own' } | { kind: 'regular' } | { kind: 'share'; spaceId: string }

/**
 * The batch a filled form is: the pod with its lead, then its other
 * positions. Several of one title go as a count, which Harbor takes only for
 * open ones; a row with a holder is one position. A row with no title is no
 * position: the form does not send while such a row names a holder or a count.
 */
export function podFormOps(form: {
    /** An existing space to put on the chart; `name` is then its name. */
    adopt?: string
    name: string
    visibility: spaces.Pod['visibility']
    /** Its channel; its own autonomous one when left out. */
    channel?: PodChannel
    purpose: string
    parent: string | undefined
    lead: { title: string; holder: string | undefined }
    rows: ReadonlyArray<Pick<Row, 'title' | 'holder' | 'count'>>
}): { ops: spaces.ChartOp[]; ref: string } {
    const ref = 'new:pod'
    const purpose = form.purpose.trim()
    const shared = {
        ...(purpose ? { purpose } : {}),
        ...(form.parent ? { parent: form.parent } : {}),
        lead: { title: form.lead.title.trim() || 'Lead', ...(form.lead.holder ? { holder: form.lead.holder } : {}) },
    }
    const channel = form.channel ?? { kind: 'own' }
    // A shared channel's visibility and autonomy are that space's, so the batch says neither (harbor refuses them).
    const where = channel.kind === 'share' ? { space: channel.spaceId }
        : { visibility: form.visibility, ...(channel.kind === 'regular' ? { autonomous: false as const } : {}) }
    const titled = form.rows.some((row) => row.title.trim())
    // A space put on the chart is `adopt_space`, which gives the pod no ref (2026-12-02: a pod has its own id): one with
    // positions to make in it is made in the space by name instead, which the batch can point at.
    const ops: spaces.ChartOp[] = [form.adopt && !titled
        ? { op: 'adopt_space', spaceId: form.adopt, ...shared }
        : form.adopt
            ? { op: 'create_pod', ref, name: form.name.trim(), space: form.adopt, ...shared }
            : { op: 'create_pod', ref, name: form.name.trim(), ...where, ...shared }]
    for (const row of form.rows) {
        const title = row.title.trim()
        if (!title) continue
        ops.push({ op: 'create_position', pod: ref, title, ...(row.holder ? { holder: row.holder } : row.count > 1 ? { count: row.count } : {}) })
    }
    return { ops, ref }
}

export function PodDialog({ orgId, chart, members, memberOf = [], selfMemberId, selfIsAdmin, adopt, parent: initialParent, onClose, onDone }: {
    orgId: string
    chart: Chart
    /** Everyone in the org: who can be given a position is worked out here. */
    members: readonly Member[]
    /** The spaces this member is in: a channel is shared only by its members (harbor core/chart.ts channelOf). */
    memberOf?: ReadonlyArray<Pick<spaces.Space, 'id' | 'name'> & { archived?: boolean }>
    selfMemberId: string | undefined
    selfIsAdmin: boolean
    /** An existing space to put on the chart, in place of making one. */
    adopt?: Pick<spaces.Space, 'id' | 'name' | 'visibility'>
    /** The pod it opens under. */
    parent?: string
    onClose: () => void
    /** The pod is on the chart: its channel's space id, to land in. */
    onDone: (spaceId: string) => void
}) {
    const self = useMemo(() => ({ memberId: selfMemberId, admin: selfIsAdmin }), [selfMemberId, selfIsAdmin])
    // A pod goes under a pod this member manages; the top of the chart is an admin's (harbor policy.ts canPlaceAtTop).
    const parents = useMemo(() => chart.pods.filter((p) => !p.archived && canManagePod(chart, p.id, self)).sort((a, b) => a.name.localeCompare(b.name)), [chart, self])
    // The channels it can share: the spaces this member is in, and the pods in them, each by the space it points at.
    const shareable = useMemo(() => {
        const live = memberOf.filter((s) => !s.archived)
        const mine = new Set(live.map((s) => s.id))
        return {
            spaces: [...live].sort((a, b) => a.name.localeCompare(b.name)),
            pods: chart.pods.filter((p) => mine.has(p.spaceId) && !p.archived).sort((a, b) => a.name.localeCompare(b.name)),
        }
    }, [memberOf, chart.pods])
    const holders = useMemo(() => members.filter(canHoldPosition), [members])
    const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members])

    const [name, setName] = useState('')
    const [parent, setParent] = useState<string>(() => (initialParent && parents.some((p) => p.id === initialParent) ? initialParent : selfIsAdmin ? TOP : parents[0]?.id ?? TOP))
    const [purpose, setPurpose] = useState('')
    const [leadTitle, setLeadTitle] = useState('Lead')
    const [leadHolder, setLeadHolder] = useState<string | undefined>(selfMemberId)
    const [rows, setRows] = useState<Row[]>([])
    const [visibility, setVisibility] = useState<spaces.Pod['visibility']>('open')
    const [channelKind, setChannelKind] = useState<PodChannel['kind']>('own')
    /** What is picked to share: `space:<id>` or `pod:<id>`, each a space in the end. */
    const [sharePick, setSharePick] = useState<string>('')
    const shareSpace = sharePick.startsWith('space:') ? sharePick.slice('space:'.length)
        : sharePick.startsWith('pod:') ? chart.pods.find((p) => p.id === sharePick.slice('pod:'.length))?.spaceId
        : undefined
    const shareName = shareSpace ? (shareable.spaces.find((s) => s.id === shareSpace)?.name ?? chart.pods.find((p) => p.spaceId === shareSpace)?.spaceName) : undefined
    const channel: PodChannel = channelKind === 'share' ? { kind: 'share', spaceId: shareSpace ?? '' } : { kind: channelKind }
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
        : !adopt && channelKind === 'share' && !shareSpace ? 'Pick the channel this pod shares, or give it its own.'
        : null
    const canSubmit = (adopt !== undefined || name.trim().length > 0) && !problem && !busy

    const others = [...new Set(taken)].filter((id) => id !== selfMemberId)
    const told = others.map(nameOf)
    // Being given a position starts no agent's turn (2026-12-01, Arjun: the DRI assigns and wakes the agents): said here, where an agent is being picked.
    const agentsPicked = others.filter((id) => byId.get(id)?.kind === 'agent').length
    const label = adopt ? `#${adopt.name}` : channelKind === 'share' && shareName ? `#${shareName}` : name.trim() ? `#${name.trim()}` : 'the pod’s channel'
    const tell = told.length === 0 ? null
        : `${told.length <= 3 ? told.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${told.length} members`} will ${adopt ? 'be added to' : 'join'} ${label}, and one message there names ${told.length === 1 ? 'their position' : 'their positions'}.`
            + (agentsPicked > 0 ? ` ${agentsPicked === 1 ? 'An agent is' : 'Agents are'} not started by it: give ${agentsPicked === 1 ? 'it' : 'them'} a task or mention ${agentsPicked === 1 ? 'it' : 'them'}.` : '')

    const setRow = (key: number, patch: Partial<Row>): void => setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    const addRow = (): void => setRows((list) => [...list, { key: nextKey.n++, title: '', holder: undefined, count: 1 }])

    const submit = async (): Promise<void> => {
        if (!canSubmit) return
        setBusy(true)
        setRefused(null)
        const { ops, ref } = podFormOps({ ...(adopt ? { adopt: adopt.id } : {}), name: adopt?.name ?? name, visibility, channel, purpose, parent: top ? undefined : parent, lead: { title: leadTitle, holder: leadHolder }, rows })
        try {
            const applied = await applyChart(orgId, ops)
            // Land in the pod's channel: the one it shares, or the space made for it.
            const made = applied.chart.pods.find((p) => p.id === applied.created.pods[ref])
            onDone(adopt?.id ?? made?.spaceId ?? (channel.kind === 'share' ? channel.spaceId : ''))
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
                            : 'A pod is a team on the chart: a lead, the positions under it, and a channel where they work.'}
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
                                        {parents.map((p) => <SelectItem key={p.id} value={p.id}>#{p.name}</SelectItem>)}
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
                                <legend className="mb-1 text-xs font-medium text-muted-foreground">Channel</legend>
                                <label className="flex items-start gap-2 text-sm"><input type="radio" name="pod-channel" className="mt-1" checked={channelKind === 'own'} onChange={() => { setChannelKind('own'); setRefused(null) }} /><span>Its own autonomous channel<span className="block text-xs text-muted-foreground">A new space named after the pod, run by an agent: its lead, when an agent leads it, or one named later in its settings.</span></span></label>
                                <label className="flex items-start gap-2 text-sm"><input type="radio" name="pod-channel" className="mt-1" checked={channelKind === 'share'} onChange={() => { setChannelKind('share'); setRefused(null) }} /><span>Share an existing channel<span className="block text-xs text-muted-foreground">Its people work in a space you are in, beside whoever is there already. That space keeps its own settings.</span></span></label>
                                {channelKind === 'share' && (
                                    <div className="ml-6">
                                        <Select value={sharePick} onValueChange={(value) => { setSharePick(value); setRefused(null) }}>
                                            <SelectTrigger aria-label="Channel to share" className="h-9 w-full text-sm"><SelectValue placeholder="Pick a space or a pod" /></SelectTrigger>
                                            <SelectContent>
                                                {shareable.pods.length > 0 && <SelectGroup><SelectLabel>Pods</SelectLabel>{shareable.pods.map((p) => <SelectItem key={p.id} value={`pod:${p.id}`}>{p.name}{p.spaceName !== p.name ? ` (in #${p.spaceName})` : ''}</SelectItem>)}</SelectGroup>}
                                                {shareable.spaces.length > 0 && <SelectGroup><SelectLabel>Spaces</SelectLabel>{shareable.spaces.map((s) => <SelectItem key={s.id} value={`space:${s.id}`}>#{s.name}</SelectItem>)}</SelectGroup>}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                )}
                                <label className="flex items-start gap-2 text-sm"><input type="radio" name="pod-channel" className="mt-1" checked={channelKind === 'regular'} onChange={() => { setChannelKind('regular'); setRefused(null) }} /><span>Its own regular channel<span className="block text-xs text-muted-foreground">A new space named after the pod, where agents work when they are asked.</span></span></label>
                            </fieldset>
                        )}

                        {!adopt && channelKind !== 'share' && (
                            <fieldset className="flex flex-col gap-2" disabled={busy}>
                                <legend className="mb-1 text-xs font-medium text-muted-foreground">Who can find its channel</legend>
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
