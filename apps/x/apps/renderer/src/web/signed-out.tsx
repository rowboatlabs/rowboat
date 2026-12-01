import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { openServerDialog } from '@/lib/server-dialog'
import { beginSignIn, type SignInProvider } from './account'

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
        icon: (
            <svg className="size-4" viewBox="0 0 24 24" aria-hidden>
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
            </svg>
        ),
    },
    {
        id: 'azure',
        label: 'Microsoft',
        icon: (
            <svg className="size-4" viewBox="0 0 24 24" aria-hidden>
                <path d="M1 1h10.5v10.5H1z" fill="#F25022" />
                <path d="M12.5 1H23v10.5H12.5z" fill="#7FBA00" />
                <path d="M1 12.5h10.5V23H1z" fill="#00A4EF" />
                <path d="M12.5 12.5H23V23H12.5z" fill="#FFB900" />
            </svg>
        ),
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
    const [busy, setBusy] = useState<SignInProvider | null>(null)
    const signIn = (provider: SignInProvider) => {
        setBusy(provider)
        beginSignIn(`${window.location.pathname}${window.location.search}`, provider).catch((err: unknown) => {
            setBusy(null)
            toast.error(err instanceof Error ? err.message : 'Sign-in failed.')
        })
    }
    return (
        <main className="flex h-svh flex-1 items-center justify-center p-8">
            <div className="w-full max-w-xs text-center">
                <img src="/logo-only.png" alt="" className="mx-auto size-10 rounded-lg" />
                <h1 className="mt-5 text-xl font-semibold tracking-tight">Sign in to Rowboat</h1>
                <div className="mt-6 flex flex-col gap-2">
                    {PROVIDERS.map((p) => (
                        <Button key={p.id} variant="outline" className="w-full gap-2" onClick={() => signIn(p.id)} disabled={busy !== null}>
                            {p.icon}
                            {busy === p.id ? 'Redirecting…' : `Continue with ${p.label}`}
                        </Button>
                    ))}
                </div>
                <p className="mt-4 text-xs text-muted-foreground">New here? Continuing creates your account.</p>
                <button type="button" className="mt-4 text-xs text-muted-foreground hover:underline" onClick={() => openServerDialog({ kind: 'join' })}>
                    Have an invite link?
                </button>
            </div>
        </main>
    )
}
