import { useEffect, useMemo, useState } from 'react'
import { Check, Hash, Plus } from 'lucide-react'

import type { spaces } from '@x/shared'
import { defaultSpaceAgentName } from '@x/shared/dist/spaces.js'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input, NativeSelect, Radio } from '@/components/kit/input'
import { SearchField } from '@/components/kit/search-field'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { refreshMembers, useOrgRoster } from '@/hooks/use-space-members'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { invokeSpace } from '@/lib/spaces-invoke'
import { mayAdd } from '@/lib/spaces-direct'
import { Textarea } from '@/components/kit/textarea'
import { invalidateSpaceDirectory, useSpaceDirectory } from '@/hooks/use-space-directory'
import * as analytics from '@/lib/analytics'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'

// Making a space (moved out of the sidebar 2026-12-02 so the chart opens the
// same form). A space is regular or autonomous (Arjun, 2026-12-02:
// "autonomous channels"; harbor spec §5 Autonomous spaces): an autonomous
// space has a DRI, a team agent that runs it with no one having to step in,
// and a charter, the file CHARTER.md, saying what it is for. Making it starts
// no agent: the DRI starts when something is asked of the space.
//
// The space's own agent runs an autonomous space made here, and the form
// does not ask (Arjun, 2026-12-20: "remove the choice of 'this space's own
// agent' from the first page and default to it. The user can later change it
// in the space settings"). Harbor makes that agent with the space, as its
// creator's, so anyone can. Until then the form had a DRI picker, since only
// an admin could have the space's own agent run it.
//
// An org admin can also say which space the new one reports to (harbor spec
// §5 Spaces that report to spaces): the same setting as in a space's
// settings, set once the space exists.
//
// The form is Slack's three steps (Arjun, 2026-12-21: "take inspiration from
// slack on redesigning the 'new channel' ui"): the name alone, with what a
// space is for; then what kind of space and who sees it; and once it exists,
// who to add, everyone in the org or specific people, which can be skipped.
// The space is made at step two, so closing the last step keeps it, and
// onCreated runs when the flow ends however it ends.

export type SpaceKindChoice = 'regular' | 'autonomous'

const NAME_MAX = 128
// Harbor's add takes at most 100 members (protocol api.ts addMembers).
const ADD_MAX = 100

type Step = 'name' | 'details' | 'people'

export function NewSpaceDialog({ org, open, onOpenChange, selfIsAdmin = false, initial, onCreated, onImport }: {
    /** The org the space is made in; its spaces are what an admin's new space can report to. */
    org: OrgWithSpaces
    open: boolean
    onOpenChange: (open: boolean) => void
    /** An org admin says which space the new one reports to, and may import from Slack. */
    selfIsAdmin?: boolean
    /** What the form opens with: the Agents page opens it autonomous. */
    initial?: { kind?: SpaceKindChoice }
    onCreated: (space: spaces.Space) => void
    /** Offered to org admins only: Slack import is an admin tool (2026-12-04). */
    onImport?: () => void
}) {
    const orgId = org.id
    const directory = useSpaceDirectory(orgId, open)
    const [step, setStep] = useState<Step>('name')
    const [name, setName] = useState('')
    const [visibility, setVisibility] = useState<'private' | 'open'>('private')
    const [kind, setKind] = useState<SpaceKindChoice>('regular')
    const [reportsTo, setReportsTo] = useState('')
    const [charter, setCharter] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const [created, setCreated] = useState<spaces.Space | null>(null)
    // Each opening starts clean, from what it was opened with.
    useEffect(() => {
        if (!open) return
        setStep('name')
        setName('')
        setVisibility('private')
        setKind(initial?.kind ?? 'regular')
        setReportsTo('')
        setCharter('')
        setCreated(null)
    }, [open, initial?.kind])

    const autonomous = kind === 'autonomous'
    const openBlocked = visibility === 'open' && (!directory.loaded || !directory.supported || !!directory.error)
    const named = name.trim().length > 0
    const ready = named && !submitting && !openBlocked
    // A new space reports to nothing yet, so every live shared space of theirs can be the one above it.
    const above = useMemo(() => org.spaces.filter((s) => s.kind !== 'direct' && !s.archived).sort((a, b) => a.name.localeCompare(b.name)), [org.spaces])

    // The flow ends, by Add, Skip or closing: hand the new space on.
    const finish = (space: spaces.Space): void => {
        onOpenChange(false)
        onCreated(space)
    }

    const create = async (): Promise<void> => {
        if (!ready) return
        setSubmitting(true)
        try {
            const words = charter.trim()
            const { space } = await window.ipc.invoke('spaces:createSpace', {
                orgId, name: name.trim(), visibility,
                // No DRI named: the space's own agent runs it.
                ...(autonomous ? { autonomous: { ...(words ? { charter: words } : {}) } } : {}),
            })
            // The space is made either way; a refusal here leaves it reporting to none, which its settings can put right.
            if (selfIsAdmin && reportsTo) {
                await window.ipc.invoke('spaces:setReportsTo', { orgId, spaceId: space.id, reportsTo })
                    .catch((err) => toast.error(`${space.name} was created, but could not be set to report to ${above.find((s) => s.id === reportsTo)?.name ?? 'that space'}: ${err instanceof Error ? err.message : 'try again in its settings'}`))
            }
            if (space.visibility !== visibility) toast('The server created this space as private. Update the server to create open spaces.')
            if (autonomous && !space.autonomous) toast('The server created a regular space. Update the server to make autonomous spaces.')
            invalidateSpaceDirectory(orgId)
            analytics.spacesSpaceCreated()
            setCreated(space)
            setStep('people')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not create the space')
        } finally {
            setSubmitting(false)
        }
    }

    const close = (next: boolean): void => {
        if (submitting || next) return
        if (created) finish(created)
        else onOpenChange(false)
    }

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto" onOpenAutoFocus={step === 'people' ? (e) => e.preventDefault() : undefined}>
                {step === 'people' && created ? (
                    <AddPeopleStep org={org} space={created} selfIsAdmin={selfIsAdmin} onDone={() => finish(created)} />
                ) : (
                    <>
                        <DialogHeader>
                            <DialogTitle>Create a space</DialogTitle>
                            {step === 'details'
                                ? <DialogDescription className="flex items-center gap-0.5 truncate"><Hash aria-hidden className="size-3.5 shrink-0" />{name.trim()}</DialogDescription>
                                : <DialogDescription className="sr-only">Name the space, then choose its kind and who can see it.</DialogDescription>}
                        </DialogHeader>
                        <form
                            className="flex flex-col gap-5"
                            onSubmit={(event) => {
                                event.preventDefault()
                                if (step === 'name') { if (named) setStep('details') }
                                else void create()
                            }}
                        >
                            {step === 'name' ? (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="new-space-name" className="text-base font-medium">Name</label>
                                    {/* Exception: Slack's field, the # the space will carry and what is left of the name's length,
                                        drawn as the kit's field (bg-field, a hairline on hover); the kit has no field with a prefix. */}
                                    <div className="flex h-9 items-center gap-2 rounded-md border border-transparent bg-field px-3 text-base transition-colors hover:border-input focus-within:border-ring focus-within:bg-background">
                                        <Hash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                                        <Input variant="bare" id="new-space-name" autoFocus maxLength={NAME_MAX} value={name} onChange={(event) => setName(event.target.value)}
                                            placeholder="e.g. launch-plan" className="min-w-0 flex-1" />
                                        <span aria-live="polite" className="shrink-0 tabular-nums text-sm text-muted-foreground">{NAME_MAX - name.length}</span>
                                    </div>
                                    <p className="text-sm text-muted-foreground">Spaces are where people and agents work around a topic. Use a name that is easy to find and understand.</p>
                                    {selfIsAdmin && onImport && (
                                        <p className="text-sm text-muted-foreground">Moving from Slack? <TextButton onClick={() => { onOpenChange(false); onImport() }}>Import your channels</TextButton></p>
                                    )}
                                </div>
                            ) : (
                                <fieldset className="flex flex-col gap-5" disabled={submitting}>
                                    <fieldset className="space-y-3">
                                        <legend className="mb-2 text-base font-medium">Kind</legend>
                                        <label className="flex items-start gap-2 text-base"><Radio name="space-kind" checked={kind === 'regular'} onChange={() => setKind('regular')} /><span>Regular<span className="block text-sm text-muted-foreground">People and agents talk here, and agents work when they are asked.</span></span></label>
                                        <label className="flex items-start gap-2 text-base"><Radio name="space-kind" checked={kind === 'autonomous'} onChange={() => setKind('autonomous')} /><span>Autonomous<span className="block text-sm text-muted-foreground">An agent, its DRI, runs it: it hears whatever is asked of no one, splits it into tasks for the members, and follows them through. You can step in, and never have to.</span></span></label>
                                    </fieldset>
                                    {autonomous && (
                                        <Card variant="soft" size="sm" className="flex flex-col gap-3">
                                            {/* One plain line for what happens (Arjun, 2026-12-20), with the name Harbor gives the agent (protocol defaultSpaceAgentName). */}
                                            <p className="text-sm text-muted-foreground">This will create <span className="font-medium text-foreground">{defaultSpaceAgentName(name.trim())}</span> as the manager for this autonomous space. It can work with or create new agents in the space and make sure work gets done.</p>
                                            <label className="flex flex-col gap-1">
                                                <span className="text-sm font-medium text-muted-foreground">Charter</span>
                                                <Textarea aria-label="Charter" value={charter} maxLength={20_000} rows={4} placeholder="What this space owns, how it works, and what done looks like. Saved as CHARTER.md, which every agent here reads first."
                                                    onChange={(event) => setCharter(event.target.value)} />
                                            </label>
                                        </Card>
                                    )}
                                    <fieldset className="space-y-3">
                                        <legend className="mb-2 text-base font-medium">Visibility</legend>
                                        <label className="flex items-start gap-2 text-base"><Radio name="visibility" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>Private – only specific people<span className="block text-sm text-muted-foreground">Only space members can read and participate.</span></span></label>
                                        <label className="flex items-start gap-2 text-base"><Radio name="visibility" checked={visibility === 'open'} disabled={!directory.loaded || !directory.supported || !!directory.error} onChange={() => setVisibility('open')} /><span>Open – anyone in <span className="font-medium">{org.name}</span><span className="block text-sm text-muted-foreground">Anyone in the team can browse and join.</span></span></label>
                                    </fieldset>
                                    {directory.error && <p role="alert" className="text-base text-muted-foreground">Could not check open-space support. You can still create a private space.</p>}
                                    {directory.loaded && !directory.supported && <p className="text-base text-muted-foreground">Update this server to create open spaces.</p>}
                                    {selfIsAdmin && above.length > 0 && (
                                        <label className="flex flex-col gap-1 text-base">
                                            <span className="font-medium">Reports to <span className="font-normal text-muted-foreground">(optional)</span></span>
                                            <NativeSelect aria-label="Reports to" value={reportsTo} onChange={(event) => setReportsTo(event.target.value)}>
                                                <option value="">No space</option>
                                                {above.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                                            </NativeSelect>
                                            <span className="text-sm text-muted-foreground">{reportsTo
                                                ? `This space’s agent joins ${above.find((s) => s.id === reportsTo)?.name} to post updates and ask its agent for what it needs. No agent from there joins this space.`
                                                : 'Pick a space, and this space’s agent posts its updates there. You can set it later in the space’s settings.'}</span>
                                        </label>
                                    )}
                                </fieldset>
                            )}
                            <div className="flex items-center gap-2">
                                <span className="flex-1 text-sm text-muted-foreground">Step {step === 'name' ? 1 : 2} of 2</span>
                                {step === 'name' ? (
                                    <Button type="submit" disabled={!named}>Next</Button>
                                ) : (
                                    <>
                                        <Button type="button" variant="outline" disabled={submitting} onClick={() => setStep('name')}>Back</Button>
                                        <Button type="submit" disabled={!ready}>{submitting ? <><Spinner size="sm" />Creating…</> : 'Create'}</Button>
                                    </>
                                )}
                            </div>
                        </form>
                    </>
                )}
            </DialogContent>
        </Dialog>
    )
}

// Slack's "Add people or agents to #name": everyone in the org at once, or
// specific people and agents from a list, or no one yet. Everyone means the
// org's people, not its agents: an agent works when it is asked, so it joins
// by name. Who is offered follows AddMembersDialog's rules (mayAdd).
function AddPeopleStep({ org, space, selfIsAdmin, onDone }: {
    org: OrgWithSpaces
    space: spaces.Space
    selfIsAdmin: boolean
    onDone: () => void
}) {
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const [mode, setMode] = useState<'all' | 'specific'>('all')
    const [query, setQuery] = useState('')
    const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
    const [adding, setAdding] = useState(false)

    const guestsOffered = space.visibility !== 'open' || selfIsAdmin
    const offered = useMemo(() => roster.filter((m) => m.id !== org.memberId && mayAdd(m, guestsOffered)), [roster, org.memberId, guestsOffered])
    // Everyone is the team's people: guests join a space only by name (harbor spec §4 Guests).
    const everyone = useMemo(() => offered.filter((m) => m.kind !== 'agent' && !m.guest), [offered])
    const allPossible = everyone.length > 0 && everyone.length <= ADD_MAX
    const effectiveMode = allPossible ? mode : 'specific'
    const shown = useMemo(() => {
        const q = query.trim().toLowerCase()
        return offered.filter((m) => !q || m.displayName.toLowerCase().includes(q))
    }, [offered, query])

    const toggle = (id: string) => setPicked((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else if (next.size < ADD_MAX) next.add(id)
        return next
    })

    const ids = effectiveMode === 'all' ? everyone.map((m) => m.id) : [...picked]
    const add = async () => {
        if (ids.length === 0 || adding) return
        setAdding(true)
        try {
            await invokeSpace('spaces:addMembers', { orgId: org.id, spaceId: space.id, memberIds: ids })
            refreshMembers(org.id, space.id, { force: true })
            toast.success(ids.length === 1 ? `Added to #${space.name}` : `Added ${ids.length} to #${space.name}`)
            onDone()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not add them')
            setAdding(false)
        }
    }

    return (
        <>
            <DialogHeader>
                <DialogTitle className="flex min-w-0 items-center gap-1 pr-8"><span className="shrink-0">Add people or agents to</span><Hash aria-hidden className="size-4 shrink-0" /><span className="truncate">{space.name}</span></DialogTitle>
                <DialogDescription>They’ll see #{space.name} in their sidebar. You can add more later.</DialogDescription>
            </DialogHeader>
            <fieldset className="space-y-3" disabled={adding}>
                <legend className="sr-only">Who to add</legend>
                {allPossible && (
                    <label className="flex items-center gap-2 text-base"><Radio name="add-who" checked={effectiveMode === 'all'} onChange={() => setMode('all')} /><span>Add all {everyone.length} {everyone.length === 1 ? 'person' : 'people'} in <span className="font-medium">{org.name}</span></span></label>
                )}
                <label className="flex items-center gap-2 text-base"><Radio name="add-who" checked={effectiveMode === 'specific'} onChange={() => setMode('specific')} /><span>Add specific people or agents</span></label>
            </fieldset>
            {effectiveMode === 'specific' && (
                <div className="flex flex-col gap-2">
                    <SearchField autoFocus value={query} placeholder="Search by name" onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
                    <span className="text-sm font-medium text-muted-foreground">{query.trim() ? 'Matches' : 'Suggestions'}</span>
                    <ul className="-mx-1 max-h-72 overflow-y-auto">
                        {shown.length === 0 ? (
                            <li className="px-2 py-6 text-center text-sm text-muted-foreground">{query.trim() ? 'No one matches.' : `No one else in ${org.name} to add yet.`}</li>
                        ) : shown.map((m) => {
                            const on = picked.has(m.id)
                            return (
                                <li key={m.id} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-accent">
                                    <MemberAvatar orgId={org.id} avatarUrl={m.avatarUrl} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} />
                                    <span className="min-w-0 truncate text-base">{m.displayName}</span>
                                    {m.kind === 'agent' && <AgentBadge agentKind={m.agentKind} agentConnection={m.agentConnection} />}
                                    <span className="flex-1" />
                                    <IconButton label={on ? `Remove ${m.displayName}` : `Add ${m.displayName}`} aria-pressed={on} variant={on ? 'default' : 'ghost'} onClick={() => toggle(m.id)}>
                                        {on ? <Check /> : <Plus />}
                                    </IconButton>
                                </li>
                            )
                        })}
                    </ul>
                </div>
            )}
            <DialogFooter>
                <Button variant="outline" disabled={adding} onClick={onDone}>Skip for now</Button>
                {ids.length > 0 && <Button disabled={adding} onClick={() => void add()}>{adding && <Spinner size="sm" />}{effectiveMode === 'all' || ids.length === 1 ? 'Add' : `Add ${ids.length}`}</Button>}
            </DialogFooter>
        </>
    )
}
