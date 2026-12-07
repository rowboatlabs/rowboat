import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { useOrgRoster } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { isDeparted, isOthersPersonalAgent, isSelfDirect, isRetiredAgent, otherParticipant } from '@/lib/spaces-direct'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// "New message": pick a person, land in the DM. Get-or-create on the org, so
// picking someone you already talk to just opens that conversation. The
// candidates are everyone on this org (the org-wide roster, 2026-09-29).

export function NewDirectDialog({ org, open, onOpenChange, onOpened }: {
    org: OrgWithSpaces
    open: boolean
    onOpenChange: (open: boolean) => void
    onOpened: (orgId: string, spaceId: string) => void
}) {
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const [query, setQuery] = useState('')
    const [active, setActive] = useState(0)
    const [opening, setOpening] = useState<string | null>(null)
    const listRef = useRef<HTMLDivElement>(null)

    // Who already has a DM with you floats up; then A–Z (the roster's order).
    const existing = useMemo(() => {
        const set = new Set<string>()
        for (const dm of org.directs) {
            if (isSelfDirect(dm, org.memberId)) set.add(org.memberId)
            const other = otherParticipant(dm, org.memberId)
            if (other) set.add(other)
        }
        return set
    }, [org.directs, org.memberId])
    // You are always first: notes to self is the one DM everyone has.
    const candidates = useMemo(() => {
        const q = query.trim().toLowerCase()
        const me = roster.find((m) => m.id === org.memberId)
        const self = me && (!q || 'you'.includes(q) || 'me'.includes(q) || me.displayName.toLowerCase().includes(q)) ? [me] : []
        const others = roster
            // A deleted account, or someone else's personal agent, is never offered
            // (2026-10-13, 2026-10-26): Harbor refuses the DM. Nor is Ro while it is off (2026-10-30).
            // Nor a space connection's member (harbor spec §8 Space connections, 2026-11-28): it posts in its own space only.
            .filter((m) => m.id !== org.memberId && !isDeparted(m) && !isOthersPersonalAgent(m, org.memberId) && !isRetiredAgent(m) && !isConnectionMember(m) && (!q || m.displayName.toLowerCase().includes(q)))
            .sort((a, b) => Number(existing.has(b.id)) - Number(existing.has(a.id)))
        return self.concat(others)
    }, [roster, org.memberId, query, existing])

    useEffect(() => {
        if (!open) return
        setQuery('')
        setActive(0)
        setOpening(null)
    }, [open])
    useEffect(() => {
        setActive((i) => Math.min(i, Math.max(0, candidates.length - 1)))
    }, [candidates.length])
    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
    }, [active])

    const pick = async (memberId: string) => {
        if (opening) return
        setOpening(memberId)
        try {
            const { space } = await window.ipc.invoke('spaces:openDirect', { orgId: org.id, memberId })
            // The listing carries the label the sidebar renders — refresh
            // before landing so the new row paints with a name, not an id.
            await refreshSpacesOrgs()
            onOpenChange(false)
            onOpened(org.id, space.id)
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not open the conversation', 'error')
        } finally {
            setOpening(null)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-sm gap-0 p-0" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="px-4 pb-2 pt-4">
                    <DialogTitle className="text-base">New message</DialogTitle>
                    <DialogDescription className="text-sm">A private conversation with someone in {org.name}.</DialogDescription>
                </DialogHeader>
                <div className="px-3 pb-2">
                    <Input
                        autoFocus
                        value={query}
                        placeholder="To: a teammate's name"
                        className="h-8 text-base"
                        onChange={(e) => {
                            setQuery(e.target.value)
                            setActive(0)
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'ArrowDown') {
                                e.preventDefault()
                                setActive((i) => Math.min(i + 1, candidates.length - 1))
                            } else if (e.key === 'ArrowUp') {
                                e.preventDefault()
                                setActive((i) => Math.max(i - 1, 0))
                            } else if (e.key === 'Enter') {
                                e.preventDefault()
                                const m = candidates[active]
                                if (m) void pick(m.id)
                            }
                        }}
                    />
                </div>
                <div ref={listRef} className="max-h-72 overflow-y-auto border-t border-border p-1.5">
                    {candidates.length === 0 ? (
                        <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                            {roster.length === 0
                                ? `Nobody else is in ${org.name} yet — you can still message yourself.`
                                : 'No one matches.'}
                        </div>
                    ) : (
                        candidates.map((m, i) => (
                            <button
                                key={m.id}
                                type="button"
                                data-index={i}
                                onMouseEnter={() => setActive(i)}
                                onClick={() => void pick(m.id)}
                                className={cn(
                                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base',
                                    i === active && 'bg-accent',
                                )}
                            >
                                <MemberAvatar orgId={org.id} avatarUrl={m.avatarUrl} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} />
                                <span className="min-w-0 flex-1 truncate">
                                    {m.displayName}
                                    {m.id === org.memberId && <span className="text-muted-foreground"> (you) · notes to self</span>}
                                </span>
                                {m.kind === 'agent' && <AgentBadge agentKind={m.agentKind} agentConnection={m.agentConnection} />}
                                {opening === m.id ? (
                                    <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                                ) : existing.has(m.id) ? (
                                    <span className="shrink-0 text-xs text-muted-foreground">open</span>
                                ) : null}
                            </button>
                        ))
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
