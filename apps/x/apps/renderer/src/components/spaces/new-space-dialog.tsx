import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { MemberPicker } from '@/components/spaces/task-pickers'
import { invalidateSpaceDirectory, useSpaceDirectory } from '@/hooks/use-space-directory'
import * as analytics from '@/lib/analytics'
import { canBeDri } from '@/lib/spaces-chart'
import { toast } from '@/lib/toast'

// Making a space (moved out of the sidebar 2026-12-02 so the chart opens the
// same form). A space is regular or autonomous (Arjun, 2026-12-02:
// "autonomous channels"; harbor spec §5 Autonomous spaces): an autonomous
// space has a DRI, a team agent that runs it with no one having to step in,
// and a charter, the file CHARTER.md, saying what it is for. Making it starts
// no agent: the DRI starts when something is asked of the space.

export type SpaceKindChoice = 'regular' | 'autonomous'

export function NewSpaceDialog({ orgId, open, onOpenChange, roster, initial, onCreated }: {
    orgId: string
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Everyone in the org: the DRI is picked from its team agents. */
    roster: readonly spaces.Member[]
    /** What the form opens with: the chart opens it autonomous, with the agent dropped there as DRI. */
    initial?: { kind?: SpaceKindChoice; dri?: string }
    onCreated: (space: spaces.Space) => void
}) {
    const directory = useSpaceDirectory(orgId, open)
    const [name, setName] = useState('')
    const [visibility, setVisibility] = useState<'private' | 'open'>('private')
    const [kind, setKind] = useState<SpaceKindChoice>('regular')
    const [dri, setDri] = useState<string | undefined>(undefined)
    const [charter, setCharter] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const agents = useMemo(() => roster.filter(canBeDri), [roster])

    // Each opening starts clean, from what it was opened with.
    useEffect(() => {
        if (!open) return
        setName('')
        setVisibility('private')
        setKind(initial?.kind ?? 'regular')
        setDri(initial?.dri)
        setCharter('')
    }, [open, initial?.kind, initial?.dri])

    const autonomous = kind === 'autonomous'
    const openBlocked = visibility === 'open' && (!directory.loaded || !directory.supported || !!directory.error)
    const ready = name.trim().length > 0 && !submitting && !openBlocked && (!autonomous || dri !== undefined)

    const create = async (): Promise<void> => {
        if (!ready) return
        setSubmitting(true)
        try {
            const words = charter.trim()
            const { space } = await window.ipc.invoke('spaces:createSpace', {
                orgId, name: name.trim(), visibility,
                ...(autonomous && dri ? { autonomous: { dri, ...(words ? { charter: words } : {}) } } : {}),
            })
            if (space.visibility !== visibility) toast('The server created this space as private. Update the server to create open spaces.', 'info')
            if (autonomous && !space.autonomous) toast('The server created a regular space. Update the server to make autonomous spaces.', 'info')
            invalidateSpaceDirectory(orgId)
            analytics.spacesSpaceCreated()
            onOpenChange(false)
            onCreated(space)
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not create the space', 'error')
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next) }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Create a space</DialogTitle>
                    <DialogDescription>Choose who can discover and read this space, and whether an agent runs it.</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void create() }}>
                    <label className="text-sm">Name<Input autoFocus maxLength={128} value={name} onChange={(event) => setName(event.target.value)} placeholder="Space name" /></label>
                    <fieldset className="space-y-3" disabled={submitting}>
                        <legend className="mb-2 text-sm font-medium">Kind</legend>
                        <label className="flex items-start gap-2 text-sm"><input type="radio" name="space-kind" checked={kind === 'regular'} onChange={() => setKind('regular')} /><span>Regular<span className="block text-xs text-muted-foreground">People and agents talk here, and agents work when they are asked.</span></span></label>
                        <label className="flex items-start gap-2 text-sm"><input type="radio" name="space-kind" checked={kind === 'autonomous'} onChange={() => setKind('autonomous')} /><span>Autonomous<span className="block text-xs text-muted-foreground">An agent, its DRI, runs it: it hears whatever is asked of no one, splits it into tasks for the members, and follows them through. You can step in, and never have to.</span></span></label>
                    </fieldset>
                    {autonomous && (
                        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3">
                            <div className="flex flex-col gap-1">
                                <span className="text-xs font-medium text-muted-foreground">DRI</span>
                                <MemberPicker orgId={orgId} members={agents} value={dri} onChange={setDri} label="DRI" placeholder="Pick an agent" clearLabel={null} searchLabel="Search agents" className="w-full" />
                                {agents.length === 0 && <p className="text-xs text-muted-foreground">No team agents yet. Add one from Agents first: a personal agent works only for its owner and cannot run a space.</p>}
                            </div>
                            <label className="flex flex-col gap-1">
                                <span className="text-xs font-medium text-muted-foreground">Charter</span>
                                <Textarea aria-label="Charter" value={charter} maxLength={20_000} rows={4} className="text-sm" placeholder="What this space owns, how it works, and what done looks like. Saved as CHARTER.md, which every agent here reads first."
                                    onChange={(event) => setCharter(event.target.value)} />
                            </label>
                            <p className="text-xs text-muted-foreground">Making the space starts no agent. The DRI starts when someone posts here without mentioning anyone, or opens a task for no one.</p>
                        </div>
                    )}
                    <fieldset className="space-y-3" disabled={submitting}>
                        <legend className="mb-2 text-sm font-medium">Visibility</legend>
                        <label className="flex items-start gap-2 text-sm"><input type="radio" name="visibility" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>Private<span className="block text-xs text-muted-foreground">Only space members can read and participate.</span></span></label>
                        <label className="flex items-start gap-2 text-sm"><input type="radio" name="visibility" checked={visibility === 'open'} disabled={!directory.loaded || !directory.supported || !!directory.error} onChange={() => setVisibility('open')} /><span>Open<span className="block text-xs text-muted-foreground">Anyone in the team can browse and join.</span></span></label>
                    </fieldset>
                    {directory.error && <p role="alert" className="text-sm text-muted-foreground">Could not check open-space support. You can still create a private space.</p>}
                    {directory.loaded && !directory.supported && <p className="text-sm text-muted-foreground">Update this server to create open spaces.</p>}
                    <Button type="submit" disabled={!ready}>{submitting ? <><Loader2 className="size-3.5 animate-spin" />Creating…</> : autonomous ? 'Create autonomous space' : 'Create space'}</Button>
                </form>
            </DialogContent>
        </Dialog>
    )
}
