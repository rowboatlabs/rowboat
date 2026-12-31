import { useEffect, useState } from 'react'
import { getIntlLocale, t } from '@/i18n'

/**
 * When a session last moved, in a sidebar row's few characters (2026-12-24,
 * "my sessions" in rowboat, Arjun: "the time of last interaction … like 2
 * mins ago, superhuman style"): now, 2m, 3h, 2d, then the date (Dec 3, or
 * Dec 3, 2025 in another year).
 */
export function sessionAgo(iso: string, now: number = Date.now()): string {
    const at = new Date(iso)
    if (Number.isNaN(at.getTime())) return ''
    const minutes = Math.floor(Math.max(0, now - at.getTime()) / 60_000)
    if (minutes < 1) return t('time.now')
    if (minutes < 60) return t('time.minutesCompact', { n: minutes })
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return t('time.hoursCompact', { n: hours })
    const days = Math.floor(hours / 24)
    if (days < 7) return t('time.daysCompact', { n: days })
    const sameYear = at.getFullYear() === new Date(now).getFullYear()
    return at.toLocaleDateString(getIntlLocale(), sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** The time, every minute: the rows' "2m" moves on without a refetch. */
export function useMinuteClock(): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60_000)
        return () => clearInterval(timer)
    }, [])
    return now
}
