import type { spaces } from '@x/shared'
import type { ActivityTarget } from '@/lib/spaces-activity'
import type { RailSelection } from '@/lib/spaces-selection'

// The org's notifications while the app is in front of you (2026-12-10,
// Harshvardhan in rowboat: "there is no pop up in the browser"). The same
// `notify` frame that becomes an OS or browser notification while the app is
// in the background (core/spaces/notify.ts, web/notifications.ts) becomes a
// card in the corner while it is focused, so a mention elsewhere is not left
// to an unread badge. Slack's in-app banner. The org has already decided who
// hears and why; this only decides where you already are, and stays quiet there.
// The card is components/spaces/notify-toast.tsx, the wiring hooks/use-notify-toasts.tsx.

export type NotifyFrame = Extract<spaces.ServerFrame, { kind: 'notify' }>

/** What is on screen: the open space and what its rail shows. */
export interface ViewingPlace {
    orgId: string
    spaceId?: string
    rail: RailSelection
}

/** Is the message's own place already open? A thread's reply is seen in that thread; a root in the stream. */
export function isViewing(place: ViewingPlace | null, orgId: string, frame: NotifyFrame): boolean {
    if (!place || place.orgId !== orgId || place.spaceId !== frame.spaceId) return false
    if (frame.threadRootId) return place.rail.kind === 'thread' && place.rail.rootMessageId === frame.threadRootId
    return place.rail.kind === 'general'
}

/** Show it in the app: focused (the background has the OS's), and not where you already are. */
export function shouldToast(place: ViewingPlace | null, orgId: string, frame: NotifyFrame, focused: boolean): boolean {
    return focused && !isViewing(place, orgId, frame)
}

/** The sender's name, off the org's title ("Harsh mentioned you · design") when the roster has not got it. */
export function senderName(frame: NotifyFrame, roster?: ReadonlyMap<string, spaces.Member>): string {
    const known = roster?.get(frame.author.memberId)?.displayName
    if (known) return known
    return frame.title.split(' · ')[0].replace(/ (mentioned you|replied in a thread)$/, '')
}

export function targetOfFrame(orgId: string, frame: NotifyFrame): ActivityTarget {
    return {
        orgId,
        spaceId: frame.spaceId,
        rail: frame.threadRootId ? { kind: 'thread', rootMessageId: frame.threadRootId } : { kind: 'general' },
        messageId: frame.messageId,
    }
}
