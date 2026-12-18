import { Tabs, TabsList, TabsTrigger } from '@/components/kit/tabs'
import { unreadThreadCount, useMyThreads } from '@/lib/spaces-my-threads'
import { useReadStateVersion } from '@/lib/spaces-read-state'

export type ActivityHalf = 'activity' | 'threads'

/**
 * The Activity page's two halves (2026-12-18, Arjun in rowboat: "Activity and
 * threads, just be a single section", then "make the best version"): What's
 * new, the conversations with something for you, and All threads, every
 * thread you started or follow. They are the page's sections, so they are the
 * kit's tabs on a rule of their own, and each half's filters are the pills
 * under it; as two pill groups side by side they read as one long filter.
 * All threads carries the number the rail's Threads row had, the threads with
 * replies you haven't read; What's new has none, as its filters count its rows.
 */

/** One line for both halves, so the header stays put as the tabs change. */
export const ACTIVITY_DESCRIPTION = 'What’s new for you, and every thread you started or follow.'

export function ActivityTabs({ orgId, value, onChange }: { orgId: string; value: ActivityHalf; onChange: (next: ActivityHalf) => void }) {
    const { threads } = useMyThreads(orgId)
    useReadStateVersion()
    const unreadThreads = unreadThreadCount(orgId, threads)
    return (
        <Tabs value={value} onValueChange={(next) => onChange(next as ActivityHalf)} className="basis-full">
            {/* overflow-y-hidden: the list scrolls sideways, and the chosen tab's underline sits a pixel past it. */}
            <TabsList aria-label="Activity" className="overflow-y-hidden">
                <TabsTrigger value="activity">What’s new</TabsTrigger>
                <TabsTrigger value="threads" {...(unreadThreads > 0 ? { count: unreadThreads } : {})}>All threads</TabsTrigger>
            </TabsList>
        </Tabs>
    )
}
