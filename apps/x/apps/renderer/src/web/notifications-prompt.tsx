import { Bell } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { Button } from '@/components/kit/button'
import { dismissNotificationPrompt, shouldPromptForNotifications, subscribeNotificationState, turnOnNotifications } from './notifications'
import { useI18n } from '@/i18n'

// The one-time question across the top (2026-10-15), Slack's: a browser asks
// for notification permission only after a click, so the app offers it here.
// Answered either way, or set aside, it doesn't come back; the account menu
// keeps the switch.

export function NotificationsPrompt() {
    const { t } = useI18n()
    const show = useSyncExternalStore(subscribeNotificationState, shouldPromptForNotifications)
    if (!show) return null
    return (
        <div role="region" aria-label={t('web.notificationsRegion')} className="flex shrink-0 items-center justify-center gap-3 border-b border-border bg-ground-soft px-4 py-1.5 text-base">
            <Bell className="size-4 text-muted-foreground" />
            <span>{t('web.notificationsPrompt')}</span>
            <Button size="sm" onClick={() => void turnOnNotifications()}>{t('web.turnOn')}</Button>
            <Button size="sm" variant="ghost" onClick={dismissNotificationPrompt}>{t('web.notNow')}</Button>
        </div>
    )
}
