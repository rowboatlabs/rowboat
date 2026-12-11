import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { PostHogProvider } from 'posthog-js/react'
import type { CaptureResult } from 'posthog-js'
import { ThemeProvider } from '@/contexts/theme-context'
import { configureAnalyticsContext } from './lib/analytics'
import { sayUncaughtWriteFailures } from '@/lib/say-failed'
import { MeetingDetectedPopup } from '@/components/meeting-detected-popup'
import { QuickAskBar } from '@/components/quick-ask-bar'
import { ScreenPointerOverlay } from '@/components/screen-pointer-overlay'
import { HuddleWindow } from '@/components/spaces/huddle-window'

// React's development build records a performance.measure entry (with a
// serialized `detail`) for every component render — its DevTools
// "Components ⚛" track — and never clears them. Chromium keeps user-timing
// entries until told otherwise, ~1 KB each, so a dev window left open for
// hours accumulates millions of entries until Blink's allocator gives up and
// the renderer dies (blank window, `render-process-gone` exitCode=5). Clear
// the buffer periodically: the Performance panel still shows React's tracks,
// since those are emitted as trace events at call time, not read back from
// this buffer. Production React has no performance tracks, so this is dev-only.
if (import.meta.env.DEV) {
  setInterval(() => {
    performance.clearMeasures()
    performance.clearMarks()
  }, 10_000)
}

// Fetch the stable installation ID from main so renderer + main share one
// PostHog distinct_id. Falls back to PostHog's auto-generated anonymous ID
// if the IPC call fails (rare — main is always up before renderer).
async function bootstrap() {
  let installationId: string | undefined
  let apiUrl: string | undefined
  let appVersion: string | undefined
  let telemetryOptOut = false
  try {
    const result = await window.ipc.invoke('analytics:bootstrap', null)
    installationId = result.installationId
    apiUrl = result.apiUrl
    appVersion = result.appVersion
    telemetryOptOut = Boolean(result.telemetryOptOut)
  } catch (err) {
    console.error('[Analytics] Failed to bootstrap from main:', err)
  }

  configureAnalyticsContext({ apiUrl, appVersion })

  const options = {
    api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST,
    defaults: '2025-11-30' as const,
    opt_out_capturing_by_default: telemetryOptOut,
    ...(installationId ? { bootstrap: { distinctID: installationId } } : {}),
    before_send: (event: CaptureResult | null) => {
      if (telemetryOptOut) return null
      if (!event) return event
      if (appVersion) {
        event.properties = {
          ...event.properties,
          app_version: appVersion,
        }
      }
      return event
    },
    loaded: (posthogInstance?: { opt_out_capturing?: () => void }) => {
      if (telemetryOptOut && posthogInstance?.opt_out_capturing) {
        posthogInstance.opt_out_capturing()
      }
      configureAnalyticsContext({ apiUrl, appVersion })
    },
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <PostHogProvider apiKey={telemetryOptOut ? '' : (import.meta.env.VITE_PUBLIC_POSTHOG_KEY ?? '')} options={options}>
        <ThemeProvider defaultTheme="system">
          <App />
        </ThemeProvider>
      </PostHogProvider>
    </StrictMode>,
  )

  // The loaded callback applies api_url/app_version once PostHog has initialized.
}

// Utility windows load the same bundle with a hash route and render only
// their own UI — no analytics or app bootstrap needed.
if (window.location.hash === '#meeting-detected') {
  // "Meeting detected — Take Notes?" popup window; same pattern.
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <MeetingDetectedPopup />
    </StrictMode>,
  )
} else if (window.location.hash === '#quick-ask') {
  // The hover companion (global ⌥⇧Space); same pattern.
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QuickAskBar />
    </StrictMode>,
  )
} else if (window.location.hash === '#huddle') {
  // The huddle window (2026-11-25): a voice huddle with your agent; same
  // pattern, themed like the app.
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ThemeProvider defaultTheme="system">
        <HuddleWindow />
      </ThemeProvider>
    </StrictMode>,
  )
} else if (window.location.hash === '#screen-pointer') {
  // Assistant's pointer over the shared screen; same pattern.
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ScreenPointerOverlay />
    </StrictMode>,
  )
} else {
  // A write nobody caught still says so (2026-12-11, failures that say so).
  sayUncaughtWriteFailures()
  bootstrap()
}
