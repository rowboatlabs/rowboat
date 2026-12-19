import { useMemo, useState, type ReactNode } from 'react'
import { ListTodo } from 'lucide-react'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { useSpaceNames } from '@/hooks/use-spaces'
import { useOrgRoster } from '@/hooks/use-space-members'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { SpaceRefsProvider } from '@/components/spaces/space-nav'
import { TaskRow } from '@/components/spaces/task-card'
import { TextButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { memberLabel } from '@/lib/spaces-direct'
import { tasksBySpace, useAllTasks, useMyTasks, type TaskScope } from '@/lib/spaces-my-tasks'
import { useTaskRefs } from '@/lib/spaces-tasks'
import { EmptyState, LoadingState, Page, SectionTitle } from '@/components/kit/page'
import { Segmented } from '@/components/kit/segmented'
import { List } from '@/components/kit/list'

/**
 * Tasks across the server: the Activity page's Tasks tab (2026-12-19, "common
 * cal and tasks" in rowboat), which was the My tasks page (2026-12-01, "pods,
 * org charts and tasks"; harbor myTasks). Mine is that page's list: the tasks
 * you have that are still to be done, and the ones waiting for your review,
 * in every space you are in. It is the same question an agent asks when it
 * wakes ("what do I have"), drawn for a person, and the one asked every day,
 * so the tab opens on it. Everyone (harbor allTasks) is every task still to
 * be done in those spaces, whoever has it: what you ask when checking on the
 * team. Harbor decides both lists. Grouped by space; a row opens the task in
 * its own space's Tasks tab, and nothing is changed from here.
 */
const NO_ONE_HERE: ReadonlySet<string> = new Set()
/** Mine or Everyone, as last chosen on this device. */
const SCOPE_KEY = 'rowboat:spaces:activity-tasks-scope'

function storedScope(): TaskScope {
    try {
        return localStorage.getItem(SCOPE_KEY) === 'all' ? 'all' : 'mine'
    } catch { /* storage is off: Mine */ }
    return 'mine'
}

const EMPTY: Record<TaskScope, { title: string; body: string }> = {
    mine: { title: 'Nothing is waiting on you', body: 'Tasks given to you, or sent to you for review, show up here. Open a space’s Tasks tab to take one.' },
    all: { title: 'No open tasks', body: 'Tasks that are still to be done, in any space you are in, show up here. Open a space’s Tasks tab to add one.' },
}

export function ActivityTasks({ org, active = true, tabs, onOpenTask, onOpenSpaceTasks }: {
    org: OrgWithSpaces
    active?: boolean
    /** The Activity page's tabs (ActivityTabs). */
    tabs?: ReactNode
    onOpenTask: (spaceId: string, taskId: string) => void
    onOpenSpaceTasks: (spaceId: string) => void
}) {
    const [scope, setScope] = useState<TaskScope>(storedScope)
    const mine = useMyTasks(active ? org.id : null)
    // Everyone's is asked for only once it is looked at.
    const all = useAllTasks(active && scope === 'all' ? org.id : null)
    const { tasks, loaded } = scope === 'all' ? all : mine
    const chooseScope = (next: TaskScope) => {
        setScope(next)
        try { localStorage.setItem(SCOPE_KEY, next) } catch { /* storage is off: the choice lasts the session */ }
    }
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
        <Page label="Activity" title="Activity" tabs={tabs}
            description={scope === 'all'
                ? 'Every task still to be done, in every space you are in.'
                : 'The tasks you have, and the ones waiting for your review, in every space you are in.'}
            toolbar={<Segmented label="Whose tasks" value={scope} onChange={chooseScope} options={[
                { value: 'mine', label: 'Mine', ...(mine.loaded ? { count: mine.tasks.length } : {}) },
                { value: 'all', label: 'Everyone', ...(all.loaded ? { count: all.tasks.length } : {}) },
            ]} />}>
            {!loaded && <LoadingState />}
            {loaded && tasks.length === 0 && <EmptyState icon={<ListTodo />} title={EMPTY[scope].title}>{EMPTY[scope].body}</EmptyState>}
            <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
                <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}>
                    <SpaceRefsProvider refs={refsOf}>
                        {groups.map((group) => {
                            const name = spaceNames.get(group.spaceId) ?? 'A space'
                            return (
                                <section key={group.spaceId} aria-label={name} className="mb-6">
                                    <SectionTitle size="sm" className="mx-1 mb-1.5 flex items-baseline gap-2">
                                        <TextButton variant="inherit" onClick={() => onOpenSpaceTasks(group.spaceId)}>{directs.has(group.spaceId) ? name : `#${name}`}</TextButton>
                                        <span className="font-normal tabular-nums text-muted-foreground">{group.tasks.length}</span>
                                    </SectionTitle>
                                    <List aria-label={`${name} tasks`}>
                                        {group.tasks.map((task: spaces.Task) => (
                                            <TaskRow key={task.id} task={task} refs={refs} onOpen={() => onOpenTask(task.spaceId, task.id)}
                                                // Yours to check, not to do: the one kind of row here that is not assigned to you.
                                                lead={task.status === 'in_review' && task.reviewer === org.memberId && task.assignee !== org.memberId
                                                    ? <Badge variant="info" size="md">To review</Badge> : undefined} />
                                        ))}
                                    </List>
                                </section>
                            )
                        })}
                    </SpaceRefsProvider>
                </SpaceProfilesProvider>
            </SpaceMembersProvider>
        </Page>
    )
}
