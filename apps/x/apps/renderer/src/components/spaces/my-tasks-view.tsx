import { useMemo } from 'react'
import { ListTodo, Loader2 } from 'lucide-react'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { useSpaceNames } from '@/hooks/use-spaces'
import { useOrgRoster } from '@/hooks/use-space-members'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { SpacesEmpty, SpacesPage } from '@/components/spaces/page-shell'
import { SpaceRefsProvider } from '@/components/spaces/space-nav'
import { TaskRow } from '@/components/spaces/task-card'
import { TextButton } from '@/components/kit/button'
import { memberLabel } from '@/lib/spaces-direct'
import { tasksBySpace, useMyTasks } from '@/lib/spaces-my-tasks'
import { useTaskRefs } from '@/lib/spaces-tasks'

/**
 * Your tasks across the server (2026-12-01, "pods, org charts and tasks";
 * harbor myTasks): the tasks you have that are still to be done, and the
 * ones waiting for your review, in every space you are in, grouped by
 * space. Harbor decides the list. It is the same question an agent asks
 * when it wakes ("what do I have"), drawn for a person. A row opens the
 * task in its own space's Tasks tab; nothing is changed from here.
 */
const NO_ONE_HERE: ReadonlySet<string> = new Set()

export function MyTasksView({ org, active = true, onOpenTask, onOpenSpaceTasks }: {
    org: OrgWithSpaces
    active?: boolean
    onOpenTask: (spaceId: string, taskId: string) => void
    onOpenSpaceTasks: (spaceId: string) => void
}) {
    const { tasks, loaded } = useMyTasks(active ? org.id : null)
    const refs = useTaskRefs(org.id)
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const memberNames = useMemo(() => new Map(roster.map((m) => [m.id, memberLabel(m)])), [roster])
    const spaceNames = useSpaceNames(org.id)
    // The rail's order: shared spaces, then direct messages.
    const order = useMemo(() => [...org.spaces, ...org.directs].map((s) => s.id), [org.spaces, org.directs])
    const directs = useMemo(() => new Set(org.directs.map((s) => s.id)), [org.directs])
    const groups = tasksBySpace(tasks, order)
    const refsOf = useMemo(() => ({ orgId: org.id, orgAddress: org.address, spaceId: '' }), [org.id, org.address])

    return (
        <SpacesPage label="My tasks" title="My tasks" count={tasks.length}
            subtitle="The tasks you have, and the ones waiting for your review, in every space you are in.">
            {!loaded && <p className="flex items-center gap-2 px-3 py-12 text-base text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>}
            {loaded && tasks.length === 0 && (
                <SpacesEmpty icon={<ListTodo />} title="Nothing is waiting on you">
                    Tasks given to you, or sent to you for review, show up here. Open a space’s Tasks tab to take one.
                </SpacesEmpty>
            )}
            <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
                <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}>
                    <SpaceRefsProvider refs={refsOf}>
                        {groups.map((group) => {
                            const name = spaceNames.get(group.spaceId) ?? 'A space'
                            return (
                                <section key={group.spaceId} aria-label={name} className="mb-6">
                                    <h2 className="mb-1.5 flex items-baseline gap-2 px-1 text-sm font-semibold">
                                        <TextButton variant="inherit" onClick={() => onOpenSpaceTasks(group.spaceId)}>{directs.has(group.spaceId) ? name : `#${name}`}</TextButton>
                                        <span className="font-normal tabular-nums text-muted-foreground">{group.tasks.length}</span>
                                    </h2>
                                    <ul className="rounded-xl border border-border bg-background">
                                        {group.tasks.map((task: spaces.Task) => (
                                            <TaskRow key={task.id} task={task} refs={refs} onOpen={() => onOpenTask(task.spaceId, task.id)}
                                                // Yours to check, not to do: the one kind of row here that is not assigned to you.
                                                lead={task.status === 'in_review' && task.reviewer === org.memberId && task.assignee !== org.memberId
                                                    ? <span className="shrink-0 whitespace-nowrap rounded-xs bg-[var(--stream-you-wash)] px-1.5 py-0.5 text-xs font-medium text-[var(--stream-you-ink)]">To review</span> : undefined} />
                                        ))}
                                    </ul>
                                </section>
                            )
                        })}
                    </SpaceRefsProvider>
                </SpaceProfilesProvider>
            </SpaceMembersProvider>
        </SpacesPage>
    )
}
