import { Bell, CreditCard, Download, ListTree, LogOut, Monitor, Moon, Palette, Sun } from 'lucide-react'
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

// The web app's account (2026-10-13): first a slim rail beside Spaces, as
// Slack's web client has; since 2026-11-09 the row at the foot of the one
// sidebar, the rail gone. The menu itself is shared with the desktop
// (components/spaces/account-menu.tsx); the rows here are the web's own.

const DOWNLOAD_URL = 'https://github.com/rowboatlabs/rowboat/releases/latest'

/** The switch for notifications.ts: turning it on asks the browser the first time. */
function NotificationsRow() {
    const state = useSyncExternalStore(subscribeNotificationState, notificationState)
    if (state === 'unsupported') return null
    return (
        <div className="px-2 py-1.5">
            <div className="flex items-center gap-2 text-base">
                <Bell className="size-4 text-muted-foreground" />
                <span className="flex-1">Browser notifications</span>
                <Switch
                    aria-label="Browser notifications"
                    checked={state === 'on'}
                    disabled={state === 'blocked'}
                    onCheckedChange={(on) => { if (on) void turnOnNotifications(); else turnOffNotifications() }}
                />
            </div>
            {state === 'blocked' && (
                <p className="mt-1 pl-6 text-sm text-muted-foreground">Blocked for this site. Allow notifications in your browser&apos;s site settings.</p>
            )}
        </div>
    )
}

/** Sessions in the sidebar (2026-12-24): the desktop's Settings → Sidebar switch; the web has no settings page. Off by default. */
function SessionsTabRow() {
    const on = useSessionsTabEnabled()
    return (
        <div className="flex items-center gap-2 px-2 py-1.5 text-base">
            <ListTree className="size-4 text-muted-foreground" />
            <span className="flex-1">Sessions in sidebar</span>
            <Switch aria-label="Sessions in sidebar" checked={on} onCheckedChange={setSessionsTabEnabled} />
        </div>
    )
}

// Theme (2026-12-07): the desktop sets it in Settings → Appearance, which the
// web app doesn't have, so the web had no way to leave "system". Same
// ThemeProvider and storage key; only the control lives here.
const THEMES: { value: Theme; label: string; Icon: typeof Sun }[] = [
    { value: 'light', label: 'Light', Icon: Sun },
    { value: 'dark', label: 'Dark', Icon: Moon },
    { value: 'system', label: 'System', Icon: Monitor },
]

function ThemeRow() {
    const { theme, setTheme } = useTheme()
    return (
        <div className="flex items-center gap-2 px-2 py-1.5 text-base">
            <Palette className="size-4 text-muted-foreground" />
            <span className="flex-1">Theme</span>
            {/* Exception (kit/card): the track of an icon-only radio group, a segmented control; kit Segmented shows labels and pressed buttons, not radios. */}
            <div role="radiogroup" aria-label="Theme" className="flex rounded-md border border-border p-0.5">
                {THEMES.map(({ value, label, Icon }) => (
                    <IconButton key={value} type="button" role="radio" aria-checked={theme === value} label={label} tooltip={label}
                        onClick={() => setTheme(value)}
                        size="sm">
                        <Icon />
                    </IconButton>
                ))}
            </div>
        </div>
    )
}

export function WebAccount() {
    return (
            <SpacesAccountMenu email={sessionEmail()} variant="row">
                <ThemeRow />
                <NotificationsRow />
                <SessionsTabRow />
                {/* Plan and credits (2026-11-04): agents Rowboat runs bill to them, and the web app has no settings of its
                    own yet, so this opens the account app, the same page the desktop's "Manage" and an agent's Upgrade open. */}
                <a href={ACCOUNT_URL} target="_blank" rel="noreferrer" className={ACCOUNT_ROW}>
                    <CreditCard className="size-4 text-muted-foreground" /> Plan &amp; usage
                </a>
                <a href={DOWNLOAD_URL} target="_blank" rel="noreferrer" className={ACCOUNT_ROW}>
                    <Download className="size-4 text-muted-foreground" /> Get the desktop app
                </a>
                {/* A dev Harbor has no session to end. */}
                {!DEV_HARBOR && (
                    <RowButton type="button" onClick={signOut} className="flex items-center gap-2 px-2 py-1.5 text-base">
                        <LogOut className="size-4 text-muted-foreground" /> Sign out
                    </RowButton>
                )}
            </SpacesAccountMenu>
    )
}
