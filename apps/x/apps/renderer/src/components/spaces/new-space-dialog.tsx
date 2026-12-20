import { useEffect, useMemo, useState } from 'react'

import type { spaces } from '@x/shared'
import { defaultSpaceAgentName } from '@x/shared/dist/spaces.js'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input, NativeSelect, Radio } from '@/components/kit/input'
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

export type SpaceKindChoice = 'regular' | 'autonomous'

export function NewSpaceDialog({ orgId, open, onOpenChange, spaces: orgSpaces = [], selfIsAdmin = false, initial, onCreated, onImport }: {
    orgId: string
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The spaces this member is in: what an admin's new space can report to. */
    spaces?: readonly spaces.Space[]
    /** An org admin says which space the new one reports to, and may import from Slack. */
    selfIsAdmin?: boolean
    /** What the form opens with: the Agents page opens it autonomous. */
    initial?: { kind?: SpaceKindChoice }
    onCreated: (space: spaces.Space) => void
    /** Offered to org admins only: Slack import is an admin tool (2026-12-04). */
    onImport?: () => void
}) {
    const directory = useSpaceDirectory(orgId, open)
    const [name, setName] = useState('')
    const [visibility, setVisibility] = useState<'private' | 'open'>('private')
    const [kind, setKind] = useState<SpaceKindChoice>('regular')
    const [reportsTo, setReportsTo] = useState('')
    const [charter, setCharter] = useState('')
    const [submitting, setSubmitting] = useState(false)
    // Each opening starts clean, from what it was opened with.
    useEffect(() => {
        if (!open) return
        setName('')
        setVisibility('private')
        setKind(initial?.kind ?? 'regular')
        setReportsTo('')
        setCharter('')
    }, [open, initial?.kind])

    const autonomous = kind === 'autonomous'
    const openBlocked = visibility === 'open' && (!directory.loaded || !directory.supported || !!directory.error)
    const ready = name.trim().length > 0 && !submitting && !openBlocked
    // A new space reports to nothing yet, so every live shared space of theirs can be the one above it.
    const above = useMemo(() => orgSpaces.filter((s) => s.kind !== 'direct' && !s.archived).sort((a, b) => a.name.localeCompare(b.name)), [orgSpaces])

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
            onOpenChange(false)
            onCreated(space)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not create the space')
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next) }}>
            <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Create a space</DialogTitle>
                    <DialogDescription>Choose who can discover and read this space, and whether an agent runs it.</DialogDescription>
                </DialogHeader>
                {selfIsAdmin && onImport && <Button variant="outline" disabled={submitting} onClick={() => { onOpenChange(false); onImport() }}>Import from Slack</Button>}
                <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void create() }}>
                    <label className="text-base">Name<Input autoFocus maxLength={128} value={name} onChange={(event) => setName(event.target.value)} placeholder="Space name" /></label>
                    <fieldset className="space-y-3" disabled={submitting}>
                        <legend className="mb-2 text-base font-medium">Kind</legend>
                        <label className="flex items-start gap-2 text-base"><Radio name="space-kind" checked={kind === 'regular'} onChange={() => setKind('regular')} /><span>Regular<span className="block text-sm text-muted-foreground">People and agents talk here, and agents work when they are asked.</span></span></label>
                        <label className="flex items-start gap-2 text-base"><Radio name="space-kind" checked={kind === 'autonomous'} onChange={() => setKind('autonomous')} /><span>Autonomous<span className="block text-sm text-muted-foreground">An agent, its DRI, runs it: it hears whatever is asked of no one, splits it into tasks for the members, and follows them through. You can step in, and never have to.</span></span></label>
                    </fieldset>
                    {autonomous && (
                        <Card variant="soft" size="sm" className="flex flex-col gap-3">
                            {/* One plain line for what happens (Arjun, 2026-12-20), with the name Harbor gives the agent (protocol defaultSpaceAgentName). */}
                            <p className="text-sm text-muted-foreground">This will create <span className="font-medium text-foreground">{name.trim() ? defaultSpaceAgentName(name.trim()) : 'an agent'}</span> as the manager for this autonomous space. It can work with or create new agents in the space and make sure work gets done.</p>
                            <label className="flex flex-col gap-1">
                                <span className="text-sm font-medium text-muted-foreground">Charter</span>
                                <Textarea aria-label="Charter" value={charter} maxLength={20_000} rows={4} placeholder="What this space owns, how it works, and what done looks like. Saved as CHARTER.md, which every agent here reads first."
                                    onChange={(event) => setCharter(event.target.value)} />
                            </label>
                        </Card>
                    )}
                    {selfIsAdmin && above.length > 0 && (
                        <label className="flex flex-col gap-1 text-base">
                            <span className="font-medium">Reports to <span className="font-normal text-muted-foreground">(optional)</span></span>
                            <NativeSelect aria-label="Reports to" value={reportsTo} disabled={submitting} onChange={(event) => setReportsTo(event.target.value)}>
                                <option value="">No space</option>
                                {above.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </NativeSelect>
                            <span className="text-sm text-muted-foreground">{reportsTo
                                ? `This space’s agent joins ${above.find((s) => s.id === reportsTo)?.name} to post updates and ask its agent for what it needs. No agent from there joins this space.`
                                : 'Pick a space, and this space’s agent posts its updates there. You can set it later in the space’s settings.'}</span>
                        </label>
                    )}
                    <fieldset className="space-y-3" disabled={submitting}>
                        <legend className="mb-2 text-base font-medium">Visibility</legend>
                        <label className="flex items-start gap-2 text-base"><Radio name="visibility" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>Private<span className="block text-sm text-muted-foreground">Only space members can read and participate.</span></span></label>
                        <label className="flex items-start gap-2 text-base"><Radio name="visibility" checked={visibility === 'open'} disabled={!directory.loaded || !directory.supported || !!directory.error} onChange={() => setVisibility('open')} /><span>Open<span className="block text-sm text-muted-foreground">Anyone in the team can browse and join.</span></span></label>
                    </fieldset>
                    {directory.error && <p role="alert" className="text-base text-muted-foreground">Could not check open-space support. You can still create a private space.</p>}
                    {directory.loaded && !directory.supported && <p className="text-base text-muted-foreground">Update this server to create open spaces.</p>}
                    <Button type="submit" disabled={!ready}>{submitting ? <><Spinner size="sm" />Creating…</> : autonomous ? 'Create autonomous space' : 'Create space'}</Button>
                </form>
            </DialogContent>
        </Dialog>
    )
}
