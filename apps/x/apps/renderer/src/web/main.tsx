// First: the flags every later import reads as it loads (flags.ts).
import './flags'
import { StrictMode } from 'react'
// App.css brings Tailwind, the theme and the base styles (styles/theme.css);
// the desktop's App.tsx imports it, and the web app never loads App.tsx.
import '../App.css'
import { CALLBACK_PATH, completeSignIn } from './account'
import { webChannelHandlers } from './handlers'
import { installBrowserHost } from './host'
import { HUDDLE_PATH } from './huddle-window'
import { captureOpenLink, forgetJoinClick } from './links'
import { installStaleBuildReload } from './stale-build'

// The web app's entry (2026-10-09). The flags go in first (flags.ts), the host
// before the app, which is a dynamic import. A sign-in callback is finished
// before the first render, so the page never paints signed out on the way in,
// and a shared link (/open, links.ts) is put aside after it, since a sign-in
// can return there. A chunk a deploy left behind reloads the page once, and a
// render that throws shows an error, not an empty page (2026-12-11,
// stale-build.ts, app-error-boundary.tsx).

async function start() {
    installStaleBuildReload()
    const host = installBrowserHost()
    const spaces = webChannelHandlers((event) => host.emit('spaces:events', event))
    host.serve(spaces as Parameters<typeof host.serve>[0])

    // A huddle's own window (2026-12-01): its screens alone, none of the app.
    if (window.location.pathname === HUDDLE_PATH) {
        const { startHuddle } = await import('./huddle-main')
        return startHuddle(host, spaces)
    }

    let signInError: string | null = null
    if (window.location.pathname === CALLBACK_PATH) {
        try {
            window.history.replaceState(null, '', await completeSignIn(new URL(window.location.href)))
        } catch (err) {
            window.history.replaceState(null, '', '/')
            forgetJoinClick()
            signInError = err instanceof Error ? err.message : 'Sign-in failed.'
        }
    }
    captureOpenLink()

    const [{ createRoot }, { ThemeProvider }, { WebApp }, { AppErrorBoundary }] = await Promise.all([
        import('react-dom/client'),
        import('@/contexts/theme-context'),
        import('./app'),
        import('./app-error-boundary'),
    ])
    createRoot(document.getElementById('root')!).render(
        <StrictMode>
            <ThemeProvider defaultTheme="system">
                <AppErrorBoundary>
                    <WebApp signInError={signInError} />
                </AppErrorBoundary>
            </ThemeProvider>
        </StrictMode>,
    )
}

void start()
