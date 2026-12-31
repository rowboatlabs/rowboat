import { useEffect, useMemo, useState } from 'react'
import { Check, Hash, Plus } from 'lucide-react'

import type { spaces } from '@x/shared'
import { defaultSpaceAgentName } from '@x/shared/dist/spaces.js'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input, Radio } from '@/components/kit/input'
import { SearchField } from '@/components/kit/search-field'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { refreshMembers, useOrgRoster } from '@/hooks/use-space-members'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { invokeSpace } from '@/lib/spaces-invoke'
import { mayAdd } from '@/lib/spaces-direct'
import { invalidateSpaceDirectory, useSpaceDirectory } from '@/hooks/use-space-directory'
import * as analytics from '@/lib/analytics'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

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
// The form asks nothing about agents (Arjun, 2026-12-21: "don't even ask
// about autonomous"): kind, charter and Reports to are a space's settings
// (Who runs it), set once it exists. Only the Agents page's New autonomous
// space still makes one autonomous, and says so in a line.
//
// The form is Slack's three steps (Arjun, 2026-12-21: "take inspiration from
// slack on redesigning the 'new channel' ui"): the name alone, with what a
// space is for; then who sees it; and once it exists,
// who to add, everyone in the org or specific people, which can be skipped.
// The space is made at step two, so closing the last step keeps it, and
// onCreated runs when the flow ends however it ends.

export type SpaceKindChoice = 'regular' | 'autonomous'

const NAME_MAX = 128
// Harbor's add takes at most 100 members (protocol api.ts addMembers).
const ADD_MAX = 100

type Step = 'name' | 'details' | 'people'

export function NewSpaceDialog({ org, open, onOpenChange, selfIsAdmin = false, initial, onCreated, onImport }: {
    /** The org the space is made in. */
    org: OrgWithSpaces
    open: boolean
    onOpenChange: (open: boolean) => void
    /** An org admin may import from Slack. */
    selfIsAdmin?: boolean
    /** What the form opens with: the Agents page opens it autonomous. */
    initial?: { kind?: SpaceKindChoice }
    onCreated: (space: spaces.Space) => void
    /** Offered to org admins only: Slack import is an admin tool (2026-12-04). */
    onImport?: () => void
}) {
    const orgId = org.id
    const directory = useSpaceDirectory(orgId, open)
    const { t } = useI18n()
    const [step, setStep] = useState<Step>('name')
    const [name, setName] = useState('')
    const [visibility, setVisibility] = useState<'private' | 'open'>('private')
    const [submitting, setSubmitting] = useState(false)
    const [created, setCreated] = useState<spaces.Space | null>(null)
    // Each opening starts clean, from what it was opened with.
    useEffect(() => {
        if (!open) return
        setStep('name')
        setName('')
        setVisibility('private')
        setCreated(null)
    }, [open])

    const autonomous = initial?.kind === 'autonomous'
    const openBlocked = visibility === 'open' && (!directory.loaded || !directory.supported || !!directory.error)
    const named = name.trim().length > 0
    const ready = named && !submitting && !openBlocked

    // The flow ends, by Add, Skip or closing: hand the new space on.
    const finish = (space: spaces.Space): void => {
        onOpenChange(false)
        onCreated(space)
    }

    const create = async (): Promise<void> => {
        if (!ready) return
        setSubmitting(true)
        try {
            const { space } = await window.ipc.invoke('spaces:createSpace', {
                orgId, name: name.trim(), visibility,
                // No DRI named: the space's own agent runs it.
                ...(autonomous ? { autonomous: {} } : {}),
            })
            if (space.visibility !== visibility) toast('The server created this space as private. Update the server to create open spaces.')
            if (autonomous && !space.autonomous) toast('The server created a regular space. Update the server to make autonomous spaces.')
            invalidateSpaceDirectory(orgId)
            analytics.spacesSpaceCreated()
            setCreated(space)
            setStep('people')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('newSpace.createFailed'))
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
                            <DialogTitle>{t('newSpace.title')}</DialogTitle>
                            {step === 'details'
                                ? <DialogDescription className="flex items-center gap-0.5 truncate"><Hash aria-hidden className="size-3.5 shrink-0" />{name.trim()}</DialogDescription>
                                : <DialogDescription className="sr-only">{t('newSpace.descSr')}</DialogDescription>}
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
                                    <label htmlFor="new-space-name" className="text-base font-medium">{t('newSpace.nameLabel')}</label>
                                    {/* Exception: Slack's field, the # the space will carry and what is left of the name's length,
                                        drawn as the kit's field (bg-field, a hairline on hover); the kit has no field with a prefix. */}
                                    <div className="flex h-9 items-center gap-2 rounded-md border border-transparent bg-field px-3 text-base transition-colors hover:border-input focus-within:border-ring focus-within:bg-background">
                                        <Hash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                                        <Input variant="bare" id="new-space-name" autoFocus maxLength={NAME_MAX} value={name} onChange={(event) => setName(event.target.value)}
                                            placeholder={t('newSpace.namePlaceholder')} className="min-w-0 flex-1" />
                                        <span aria-live="polite" className="shrink-0 tabular-nums text-sm text-muted-foreground">{NAME_MAX - name.length}</span>
                                    </div>
                                    <p className="text-sm text-muted-foreground">{t('newSpace.nameHint')}</p>
                                    {selfIsAdmin && onImport && (
                                        <p className="text-sm text-muted-foreground">{t('newSpace.movingFromSlack')} <TextButton onClick={() => { onOpenChange(false); onImport() }}>{t('newSpace.importChannels')}</TextButton></p>
                                    )}
                                </div>
                            ) : (
                                <fieldset className="flex flex-col gap-3" disabled={submitting}>
                                    <legend className="mb-3 text-base font-medium">{t('newSpace.visibility')}</legend>
                                    <label className="flex items-start gap-2 text-base"><Radio name="visibility" checked={visibility === 'open'} disabled={!directory.loaded || !directory.supported || !!directory.error} onChange={() => setVisibility('open')} /><span>{t('newSpace.openPrefix')}<span className="font-medium">{org.name}</span></span></label>
                                    <label className="flex items-start gap-2 text-base"><Radio name="visibility" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>{t('newSpace.privateTitle')}<span className="block text-sm text-muted-foreground">{t('newSpace.privateSub')}</span></span></label>
                                    {directory.error && <p role="alert" className="text-sm text-muted-foreground">{t('newSpace.openCheckFailed')}</p>}
                                    {directory.loaded && !directory.supported && <p className="text-sm text-muted-foreground">{t('newSpace.updateServerOpen')}</p>}
                                    {/* Opened from the Agents page as a new autonomous space: say so in one line rather than ask. */}
                                    {autonomous && <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">{defaultSpaceAgentName(name.trim())}</span>{t('newSpace.agentRunsSuffix')}</p>}
                                </fieldset>
                            )}
                            <div className="flex items-center gap-2">
                                <span className="flex-1 text-sm text-muted-foreground">{t('newSpace.stepOf', { step: step === 'name' ? 1 : 2 })}</span>
                                {step === 'name' ? (
                                    <Button type="submit" disabled={!named}>{t('common.next')}</Button>
                                ) : (
                                    <>
                                        <Button type="button" variant="outline" disabled={submitting} onClick={() => setStep('name')}>{t('common.back')}</Button>
                                        <Button type="submit" disabled={!ready}>{submitting ? <><Spinner size="sm" />{t('newSpace.creating')}</> : t('common.create')}</Button>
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
    const { t } = useI18n()
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const [mode, setMode] = useState<'all' | 'specific'>('all')
    const [query, setQuery] = useState('')
    const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
    const [adding, setAdding] = useState(false)

    const guestsOffered = space.visibility !== 'open' || selfIsAdmin
    const offered = useMemo(() => roster.filter((m) => m.id !== org.memberId && m.id !== space.agentId && mayAdd(m, guestsOffered)), [roster, org.memberId, space.agentId, guestsOffered])
    // The channel's own agent (Arjun, 2026-12-21: "should we already show the channel agent as one of the agents?"): Harbor makes it
    // with the space and it is already a member, so it is shown as here, not offered. Only when it exists: Harbor skips it without a model.
    // The roster may not have it yet in the first frame, so its name falls back to the one Harbor gives it.
    const channelAgent = space.agentId ? (roster.find((m) => m.id === space.agentId) ?? { id: space.agentId, displayName: defaultSpaceAgentName(space.name), kind: 'agent' as const, agentKind: undefined, avatarUrl: undefined }) : undefined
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
            toast.success(ids.length === 1 ? t('newSpace.addedOne', { name: space.name }) : t('newSpace.addedMany', { count: ids.length, name: space.name }))
            onDone()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('newSpace.addFailed'))
            setAdding(false)
        }
    }

    return (
        <>
            <DialogHeader>
                <DialogTitle className="flex min-w-0 items-center gap-1 pr-8"><span className="shrink-0">{t('newSpace.addPeopleTitlePrefix')}</span><Hash aria-hidden className="size-4 shrink-0" /><span className="truncate">{space.name}</span></DialogTitle>
                <DialogDescription>{t('newSpace.addPeopleDesc', { name: space.name })}</DialogDescription>
            </DialogHeader>
            {channelAgent && (
                <div aria-label={t('newSpace.alreadyHere')} className="flex items-center gap-2 rounded-md bg-field px-2 py-1.5">
                    <MemberAvatar orgId={org.id} avatarUrl={channelAgent.avatarUrl} id={channelAgent.id} name={channelAgent.displayName} size="md" agent agentKind={channelAgent.agentKind} />
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate text-base">{channelAgent.displayName}</span>
                        <span className="text-sm text-muted-foreground">{space.autonomous && space.dri === space.agentId ? t('newSpace.channelAgentRuns') : t('newSpace.channelAgentMentions')}</span>
                    </span>
                    <span className="flex-1" />
                    <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground"><Check aria-hidden className="size-3.5" />{t('newSpace.alreadyHere')}</span>
                </div>
            )}
            <fieldset className="space-y-3" disabled={adding}>
                <legend className="sr-only">{t('newSpace.whoToAdd')}</legend>
                {allPossible && (
                    <label className="flex items-center gap-2 text-base"><Radio name="add-who" checked={effectiveMode === 'all'} onChange={() => setMode('all')} /><span>{everyone.length === 1 ? t('newSpace.addAllOnePrefix', { count: everyone.length }) : t('newSpace.addAllManyPrefix', { count: everyone.length })}<span className="font-medium">{org.name}</span></span></label>
                )}
                <label className="flex items-center gap-2 text-base"><Radio name="add-who" checked={effectiveMode === 'specific'} onChange={() => setMode('specific')} /><span>{t('newSpace.addSpecific')}</span></label>
            </fieldset>
            {effectiveMode === 'specific' && (
                <div className="flex flex-col gap-2">
                    <SearchField autoFocus value={query} placeholder={t('newSpace.searchByName')} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
                    <span className="text-sm font-medium text-muted-foreground">{query.trim() ? t('newSpace.matches') : t('newSpace.suggestions')}</span>
                    <ul className="-mx-1 max-h-72 overflow-y-auto">
                        {shown.length === 0 ? (
                            <li className="px-2 py-6 text-center text-sm text-muted-foreground">{query.trim() ? t('picker.noOneMatches') : t('newSpace.noOneElseToAdd', { org: org.name })}</li>
                        ) : shown.map((m) => {
                            const on = picked.has(m.id)
                            return (
                                <li key={m.id} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-accent">
                                    <MemberAvatar orgId={org.id} avatarUrl={m.avatarUrl} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} />
                                    <span className="min-w-0 truncate text-base">{m.displayName}</span>
                                    {m.kind === 'agent' && <AgentBadge agentKind={m.agentKind} agentConnection={m.agentConnection} />}
                                    <span className="flex-1" />
                                    <IconButton label={on ? t('picker.removeItem', { title: m.displayName }) : t('newSpace.addItem', { name: m.displayName })} aria-pressed={on} variant={on ? 'default' : 'ghost'} onClick={() => toggle(m.id)}>
                                        {on ? <Check /> : <Plus />}
                                    </IconButton>
                                </li>
                            )
                        })}
                    </ul>
                </div>
            )}
            <DialogFooter>
                <Button variant="outline" disabled={adding} onClick={onDone}>{t('newSpace.skipForNow')}</Button>
                {ids.length > 0 && <Button disabled={adding} onClick={() => void add()}>{adding && <Spinner size="sm" />}{effectiveMode === 'all' || ids.length === 1 ? t('common.add') : t('newSpace.addCount', { count: ids.length })}</Button>}
            </DialogFooter>
        </>
    )
}
