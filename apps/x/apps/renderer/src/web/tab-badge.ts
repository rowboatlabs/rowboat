import { useEffect, useMemo } from 'react'
import { useSpacesUnreadCounts } from '@/hooks/use-space-chat'
import { useOrgLogo } from '@/hooks/use-org-logo'

// The tab says what's waiting (2026-10-15), by the desktop dock badge's rule
// (main/src/dock-badge.ts): how many messages are for you, else a dot when
// anything is unread. The title carries it, and so does the icon, for a
// pinned tab, which shows no title. The icon is the selected org's logo when
// it has one, else Rowboat's (2026-12-07).

const BASE_TITLE = 'Rowboat Spaces'
const ICON = '/logo-only.png'

export function tabTitle({ unread, forYou }: { unread: number; forYou: number }): string {
    if (forYou > 0) return `(${forYou}) ${BASE_TITLE}`
    if (unread > 0) return `• ${BASE_TITLE}`
    return BASE_TITLE
}

const iconImages = new Map<string, Promise<HTMLImageElement>>()
function loadIcon(src: string): Promise<HTMLImageElement> {
    let image = iconImages.get(src)
    if (!image) {
        image = new Promise((resolve, reject) => {
            const img = new Image()
            img.onload = () => resolve(img)
            img.onerror = reject
            img.src = src
        })
        // One image per org's logo, and Rowboat's; drop the oldest past a handful.
        iconImages.set(src, image)
        if (iconImages.size > 8) iconImages.delete(iconImages.keys().next().value!)
    }
    return image
}

/** The icon with a dot in its corner: red for messages for you, grey for anything else unread. */
async function setTabIcon(dot: 'for-you' | 'unread' | null, icon: string = ICON): Promise<void> {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!link) return
    if (!dot) {
        link.href = icon
        return
    }
    const size = 64
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(await loadIcon(icon), 0, 0, size, size)
    ctx.beginPath()
    ctx.arc(size - 14, 14, 13, 0, Math.PI * 2)
    // A canvas takes colours, not variables (2026-12-07, "consistent-ui" in rowboat): the theme's roles, read as the icon is drawn.
    const role = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    ctx.fillStyle = role(dot === 'for-you' ? '--stream-alert' : '--muted-foreground')
    ctx.fill()
    ctx.lineWidth = 4
    ctx.strokeStyle = role('--on-color')
    ctx.stroke()
    link.href = canvas.toDataURL('image/png')
}

/** `orgId`: the selected org, whose logo is the tab's icon. */
export function useTabBadge(orgId?: string): void {
    const logo = useOrgLogo(orgId)
    const counts = useSpacesUnreadCounts()
    const total = useMemo(() => {
        let unread = 0
        let forYou = 0
        for (const badge of counts.values()) {
            unread += badge.unread
            forYou += badge.forYou
        }
        return { unread, forYou }
    }, [counts])
    useEffect(() => {
        document.title = tabTitle(total)
        void setTabIcon(total.forYou > 0 ? 'for-you' : total.unread > 0 ? 'unread' : null, logo).catch(() => {})
    }, [total, logo])
}
