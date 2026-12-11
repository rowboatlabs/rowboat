import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { spaces } from '@x/shared'
import { isConnectionMember, messageUrl } from '@x/shared/dist/spaces.js'
import { CalendarEventDialog } from '@/components/spaces/calendar-event-dialog'
import type { SlashCommand } from '@/components/spaces/composer'
import { useSpaceMembers } from '@/hooks/use-space-members'
import { draftTimes, noteCalendarEntries, viewerTimeZone, type EventDraft } from '@/lib/spaces-calendar'
import { isDeparted, isRetiredAgent } from '@/lib/spaces-direct'
import { invokeSpace } from '@/lib/spaces-invoke'
import { eventDraftFromCommand, eventDraftFromMessage } from '@/lib/spaces-message-event'
import { toast } from '@/lib/toast'

// "Add to calendar" and /event (2026-12-09, spaces-ux plans/message-to-calendar.md):
// the stream and the thread pane both open the Calendar tab's own dialog from
// here, so the two surfaces cannot drift apart. The event joins the thread it
// came from (`threadRoot`), so its card and every later notice land where it
// was agreed rather than as a new root in the stream.

interface Open {
    draft: EventDraft
    threadRoot?: string
}

export function useMessageEvent({ org, space, memberNames, spaceNames, threadRoot }: {
    org: { id: string; address: string; memberId?: string }
    space: Pick<spaces.Space, 'id' | 'name' | 'kind'>
    memberNames: ReadonlyMap<string, string>
    spaceNames?: ReadonlyMap<string, string>
    /** The thread a /event typed here belongs to: the thread pane's root. */
    threadRoot?: string
}): {
    /** Opens the dialog filled in from a message. */
    addToCalendar: (message: spaces.Message) => void
    command: SlashCommand
    /** The dialog, while it is open; render it anywhere in the pane. */
    dialog: ReactNode
} {
    const members = useSpaceMembers(org.id, space.id)
    const self = org.memberId
    const [open, setOpen] = useState<Open | null>(null)

    const spaceLabel = useMemo(() => {
        if (space.kind !== 'direct') return `#${space.name}`
        const other = members.find((m) => m.id !== self)
        return other?.displayName ?? 'this conversation'
    }, [space.kind, space.name, members, self])

    // Who can be told: a member still here, not a retired agent, not an app connection (nothing answers it).
    const canAttend = useCallback((id: string) => {
        const m = members.find((x) => x.id === id)
        return !!m && !isDeparted(m) && !isRetiredAgent(m) && !isConnectionMember(m)
    }, [members])

    const fromMessage = (message: spaces.Message) => {
        const { draft, threadRoot: root } = eventDraftFromMessage(message, {
            memberNames, ...(spaceNames ? { spaceNames } : {}), selfMemberId: self, canAttend,
            link: messageUrl(org.address, space.id, message.id),
        })
        setOpen({ draft, threadRoot: root })
    }
    // Stable across renders: MessageRow's memo does not compare its callbacks, so a
    // row keeps the first one it was given; the ref makes that one read today's roster.
    const latest = useRef(fromMessage)
    useLayoutEffect(() => { latest.current = fromMessage })
    const addToCalendar = useCallback((message: spaces.Message) => latest.current(message), [])

    const command: SlashCommand = {
        name: 'event',
        args: '<title and when>',
        hint: 'Add an event to the calendar — "standup daily at 4:30"',
        run: (args: string) => setOpen({ draft: eventDraftFromCommand(args, self), ...(threadRoot ? { threadRoot } : {}) }),
    }

    const save = async (draft: EventDraft, root: string | undefined) => {
        const times = draftTimes(draft)
        if (!times.ok) throw new Error(times.problem)
        const description = draft.description.trim()
        const written = await invokeSpace('spaces:createCalendarEntry', {
            orgId: org.id, spaceId: space.id,
            title: draft.title.trim(), ...(description ? { description } : {}),
            allDay: times.allDay, start: times.start, ...(times.end ? { end: times.end } : {}), timeZone: viewerTimeZone(),
            ...(times.recurrence ? { recurrence: times.recurrence } : {}),
            attendees: draft.attendees,
            ...(root ? { threadRoot: root } : {}),
        })
        noteCalendarEntries(org.id, space.id, [written.entry])
        // Harbor posts only when the event tags someone besides you: say where, or the card appears unexplained.
        toast(written.message ? (root ? 'Event created · posted in the thread' : `Event created · posted in ${spaceLabel}`) : 'Event created', 'success')
    }

    const dialog = open ? (
        <CalendarEventDialog
            orgId={org.id} spaceLabel={spaceLabel} members={members} selfMemberId={self}
            initial={open.draft}
            onClose={() => setOpen(null)}
            onSave={(draft) => save(draft, open.threadRoot)}
        />
    ) : null

    return { addToCalendar, command, dialog }
}
