import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ThemeProvider } from '@/contexts/theme-context'
import { HuddleWindow } from '@/components/spaces/huddle-window'
import type { webChannelHandlers } from './handlers'
import type { BrowserHost } from './host'
import { huddleWindowHandlers } from './huddle-handlers'
import { loadOrgs } from './orgs'

// The huddle's own window (2026-12-01, huddle-window.ts): the desktop's
// huddle screens on the browser's host, with what they need beside Spaces.

export async function startHuddle(host: BrowserHost, spaces: ReturnType<typeof webChannelHandlers>): Promise<void> {
    host.serve({ ...spaces, ...huddleWindowHandlers((channel, payload) => host.emit(channel, payload)) } as Parameters<BrowserHost['serve']>[0])
    // Its Harbor calls name an org; one that can't be listed fails in words later.
    await loadOrgs().catch(() => {})
    createRoot(document.getElementById('root')!).render(
        <StrictMode>
            <ThemeProvider defaultTheme="system">
                <HuddleWindow />
            </ThemeProvider>
        </StrictMode>,
    )
}
