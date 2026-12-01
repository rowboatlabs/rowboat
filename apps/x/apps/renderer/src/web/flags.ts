// What the desktop's preload publishes, set for the browser. This module is
// main.tsx's first import, because ES modules evaluate in import order and
// lib/feature-flags reads window.featureFlags as it loads. Anything that
// imports it (the blob URL helpers, the handlers) must find these set
// (2026-10-12).
// Huddles in the browser (2026-12-01): on where the deployment says so
// (VITE_WEB_HUDDLES=1), and for anyone who sets the key below, to try them in
// production. Firefox can't feed the microphone to the 16 kHz audio graph the
// call listens with, so it has none.
const tried = (() => {
    try {
        return localStorage.getItem('rowboat.web.huddles') === '1'
    } catch {
        return false
    }
})()
const huddles = (import.meta.env.VITE_WEB_HUDDLES === '1' || tried) && !/firefox/i.test(navigator.userAgent)
window.featureFlags = { spaces: true, localRuntime: false, webHuddles: huddles }
// The page has the bytes of a dropped file, never its path.
window.electronUtils = { getPathForFile: () => '', getZoomFactor: () => 1 }

export {}
