import { useEffect, useRef } from 'react'
import type { spaces } from '@x/shared'
import { isHuddleWarmReply } from '@x/spaces-client/dist/huddle-ask.js'
import { toast } from '@/components/kit/toast'
import { NotifyCard } from '@/components/spaces/notify-toast'
import { isReadyToHuddle } from '@/lib/huddle-ready'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import type { ActivityTarget } from '@/lib/spaces-activity'
import { shouldToast, targetOfFrame, type ViewingPlace } from '@/lib/spaces-notify-toast'

/**
 * The org's notify frames as in-app cards while the app is focused
 * (2026-12-10, lib/spaces-notify-toast.ts). Mount once, in SpacesView, which
 * both the desktop and the web app render. `place` is what is open now (null
 * when no space is); `rosters` names and draws senders, by org.
 */
export function useNotifyToasts({ place, rosters, onOpen }: {
    place: ViewingPlace | null
    rosters: ReadonlyMap<string, ReadonlyMap<string, spaces.Member>>
    onOpen?: (target: ActivityTarget) => void
}): void {
    // The subscription lives for the view; what it reads is always the latest.
    const latest = useRef({ place, rosters, onOpen })
    useEffect(() => { latest.current = { place, rosters, onOpen } }, [place, rosters, onOpen])
    useEffect(() => subscribeSpacesFeed((event) => {
        if (!('frame' in event) || event.frame.kind !== 'notify') return
        const { orgId, frame } = event
        const show = () => {
            const now = latest.current
            const focused = document.visibilityState === 'visible' && document.hasFocus()
            if (!now.onOpen || !shouldToast(now.place, orgId, frame, focused)) return
            const member = now.rosters.get(orgId)?.get(frame.author.memberId)
            // One card per message, however many sockets relay it (as the browser notification's tag).
            toast.custom((toastId) => (
                <NotifyCard orgId={orgId} frame={frame} member={member}
                    onOpen={() => { toast.dismiss(toastId); latest.current.onOpen?.(targetOfFrame(orgId, frame)) }}
                    onClose={() => toast.dismiss(toastId)} />
            ), { id: `notify:${orgId}/${frame.messageId}`, duration: 8_000 })
        }
        if (!frame.threadRootId || !isHuddleWarmReply(frame.body)) return show()
        // An agent's "Ready." to a huddle starting gets no card (2026-12-20).
        void isReadyToHuddle(orgId, frame.spaceId, frame.threadRootId, frame.body).then((ready) => { if (!ready) show() })
    }), [])
}
