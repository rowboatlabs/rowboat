import { Bell, CreditCard, Download, Globe, ListTree, LogOut, Monitor, Moon, Palette, Sun } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { SpacesAccountMenu } from '@/components/spaces/account-menu'
import { ACCOUNT_ROW } from '@/lib/spaces-account'
import { Switch } from '@/components/kit/switch'
import { IconButton, RowButton } from '@/components/kit/button'
import { useTheme, type Theme } from '@/contexts/theme-context'
import { sessionEmail, signOut } from './account'
import { ACCOUNT_URL, DEV_HARBOR } from './config'
import { setSessionsTabEnabled, useSessionsTabEnabled } from '@/lib/spaces-session-mute'
import { notificationState, subscribeNotificationState, turnOffNotifications, turnOnNotifications } from './notifications'
import { useI18n, type Locale } from '@/i18n'

// The web app's account (2026-10-13): first a slim rail beside Spaces, as
// Slack's web client has; since 2026-11-09 the row at the foot of the one
// sidebar, the rail gone. The menu itself is shared with the desktop
// (components/spaces/account-menu.tsx); the rows here are the web's own.

const DOWNLOAD_URL = 'https://github.com/rowboatlabs/rowboat/releases/latest'

/** The switch for notifications.ts: turning it on asks the browser the first time. */
function NotificationsRow() {
    const { t } = useI18n()
    const state = useSyncExternalStore(subscribeNotificationState, notificationState)
    if (state === 'unsupported') return null
    return (
        <div className="px-2 py-1.5">
            <div className="flex items-center gap-2 text-base">
                <Bell className="size-4 text-muted-foreground" />
                <span className="flex-1">{t('web.browserNotifications')}</span>
                <Switch
                    aria-label={t('web.browserNotifications')}
                    checked={state === 'on'}
                    disabled={state === 'blocked'}
                    onCheckedChange={(on) => { if (on) void turnOnNotifications(); else turnOffNotifications() }}
                />
            </div>
            {state === 'blocked' && (
                <p className="mt-1 pl-6 text-sm text-muted-foreground">{t('web.notificationsBlocked')}</p>
            )}
        </div>
    )
}

/** Sessions in the sidebar (2026-12-24): the desktop's Settings → Sidebar switch; the web has no settings page. Off by default. */
function SessionsTabRow() {
    const { t } = useI18n()
    const on = useSessionsTabEnabled()
    return (
        <div className="flex items-center gap-2 px-2 py-1.5 text-base">
            <ListTree className="size-4 text-muted-foreground" />
            <span className="flex-1">{t('web.sessionsInSidebar')}</span>
            <Switch aria-label={t('web.sessionsInSidebar')} checked={on} onCheckedChange={setSessionsTabEnabled} />
        </div>
    )
}

const THEMES: { value: Theme; labelKey: 'web.themeLight' | 'web.themeDark' | 'web.themeSystem'; Icon: typeof Sun }[] = [
    { value: 'light', labelKey: 'web.themeLight', Icon: Sun },
    { value: 'dark', labelKey: 'web.themeDark', Icon: Moon },
    { value: 'system', labelKey: 'web.themeSystem', Icon: Monitor },
]

function ThemeRow() {
    const { t } = useI18n()
    const { theme, setTheme } = useTheme()
    return (
        <div className="flex items-center gap-2 px-2 py-1.5 text-base">
            <Palette className="size-4 text-muted-foreground" />
            <span className="flex-1">{t('web.theme')}</span>
            {/* Exception (kit/card): the track of an icon-only radio group, a segmented control; kit Segmented shows labels and pressed buttons, not radios. */}
            <div role="radiogroup" aria-label={t('web.theme')} className="flex rounded-md border border-border p-0.5">
                {THEMES.map(({ value, labelKey, Icon }) => {
                    const label = t(labelKey)
                    return (
                        <IconButton key={value} type="button" role="radio" aria-checked={theme === value} label={label} tooltip={label}
                            onClick={() => setTheme(value)}
                            size="sm">
                            <Icon />
                        </IconButton>
                    )
                })}
            </div>
        </div>
    )
}

const LOCALES: { value: Locale; label: string }[] = [
    { value: 'zh-CN', label: '中文' },
    { value: 'en', label: 'EN' },
]

function LanguageRow() {
    const { t, locale, setLocale } = useI18n()
    return (
        <div className="flex items-center gap-2 px-2 py-1.5 text-base">
            <Globe className="size-4 text-muted-foreground" />
            <span className="flex-1">{t('web.language')}</span>
            <div role="radiogroup" aria-label={t('web.language')} className="flex rounded-md border border-border p-0.5">
                {LOCALES.map(({ value, label }) => (
                    <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={locale === value}
                        onClick={() => setLocale(value)}
                        className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${locale === value ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                        {label}
                    </button>
                ))}
            </div>
        </div>
    )
}

export function WebAccount() {
    const { t } = useI18n()
    return (
            <SpacesAccountMenu email={sessionEmail()} variant="row">
                <ThemeRow />
                <LanguageRow />
                <NotificationsRow />
                <SessionsTabRow />
                {/* Plan and credits (2026-11-04): agents Rowboat runs bill to them, and the web app has no settings of its
                    own yet, so this opens the account app, the same page the desktop's "Manage" and an agent's Upgrade open. */}
                <a href={ACCOUNT_URL} target="_blank" rel="noreferrer" className={ACCOUNT_ROW}>
                    <CreditCard className="size-4 text-muted-foreground" /> {t('web.planAndUsage')}
                </a>
                <a href={DOWNLOAD_URL} target="_blank" rel="noreferrer" className={ACCOUNT_ROW}>
                    <Download className="size-4 text-muted-foreground" /> {t('web.getDesktopApp')}
                </a>
                {/* A dev Harbor has no session to end. */}
                {!DEV_HARBOR && (
                    <RowButton type="button" onClick={signOut} className="flex items-center gap-2 px-2 py-1.5 text-base">
                        <LogOut className="size-4 text-muted-foreground" /> {t('web.signOut')}
                    </RowButton>
                )}
            </SpacesAccountMenu>
    )
}
