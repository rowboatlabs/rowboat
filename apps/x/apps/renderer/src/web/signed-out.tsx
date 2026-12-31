import { useState, type ReactNode } from 'react'
import { toast } from '@/components/kit/toast'
import { Button } from '@/components/kit/button'
import { openServerDialog } from '@/lib/server-dialog'
import { GoogleIcon, MicrosoftIcon } from "@/components/onboarding/provider-icons"
import { beginSignIn, type SignInProvider } from './account'
import { useI18n } from '@/i18n'

// The web app signed out (2026-10-13): a sign-in page, not the desktop's
// empty Spaces pane. Signing in returns to the address it started from, so
// a bookmarked space opens once you're in. An invite opens its card first
// and signs in from there (links.ts).
//
// The providers are here (2026-12-01, the one-step login): one click goes to
// the provider's account chooser and back, instead of "Sign in with Rowboat",
// then the account's login page, then a confirmation.

const PROVIDERS: { id: SignInProvider; label: string; icon: ReactNode }[] = [
    {
        id: 'google',
        label: 'Google',
        icon: <GoogleIcon className="size-4" />,
    },
    {
        id: 'azure',
        label: 'Microsoft',
        icon: <MicrosoftIcon className="size-4" />,
    },
    {
        id: 'apple',
        label: 'Apple',
        icon: (
            <svg className="size-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
            </svg>
        ),
    },
]

export function SignedOut() {
    const { t } = useI18n()
    const [busy, setBusy] = useState<SignInProvider | null>(null)
    const signIn = (provider: SignInProvider) => {
        setBusy(provider)
        beginSignIn(`${window.location.pathname}${window.location.search}`, provider).catch((err: unknown) => {
            setBusy(null)
            toast.error(err instanceof Error ? err.message : t('web.signInFailed'))
        })
    }
    return (
        <main className="flex h-svh flex-1 items-center justify-center p-8">
            <div className="w-full max-w-xs text-center">
                <img src="/logo-only.png" alt="" className="mx-auto size-10 rounded-lg" />
                {/* Exception (kit/page): the sign-in page's centred hero title under the logo, not a page header. */}
                <h1 className="mt-5 text-2xl font-semibold tracking-tight">{t('web.signInTitle')}</h1>
                <div className="mt-6 flex flex-col gap-2">
                    {PROVIDERS.map((p) => (
                        <Button key={p.id} variant="outline" className="w-full" onClick={() => signIn(p.id)} disabled={busy !== null}>
                            {p.icon}
                            {busy === p.id ? t('web.redirecting') : t('web.continueWith', { provider: p.label })}
                        </Button>
                    ))}
                </div>
                <p className="mt-4 text-sm text-muted-foreground">{t('web.newHereHint')}</p>
                <Button type="button" variant="ghost" size="sm" className="mt-4" onClick={() => openServerDialog({ kind: 'join' })}>
                    {t('web.haveInviteLink')}
                </Button>
            </div>
        </main>
    )
}
