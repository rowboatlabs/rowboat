// How the frame a server app runs in is sealed (harbor spec §8 Server apps,
// 2026-12-26), in one place with nothing imported: the client's iframe, the
// dev servers (vite.config.ts) and the tests read it here; vercel.json, the
// desktop's app:// protocol (apps/main/src/main.ts) and the page's own meta
// tag are held to it by src/web/vercel.test.ts.

/** Where the frame's page is served: the client's own origin, on the web and the desktop. */
export const APP_FRAME_URL = '/app-frame.html'

/**
 * What the frame may do. Scripts, since an app is one; forms, so a submit
 * handler runs (the frame's policy lets no form leave); dialogs and downloads,
 * which stay on the person's machine. Never allow-same-origin: that is the
 * seal. No popups and no top navigation: an app opens nothing outside itself.
 */
export const APP_FRAME_SANDBOX = 'allow-scripts allow-forms allow-modals allow-downloads'

/**
 * The frame's policy as a header, for hosts that can send one: the page's
 * own meta policy, plus `sandbox`, which only a header can say and which
 * keeps the page without an origin even when it is opened outside the
 * client's frame. Nothing remote is allowed: an app has no network.
 */
export const APP_FRAME_CSP = `sandbox ${APP_FRAME_SANDBOX}; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'`
