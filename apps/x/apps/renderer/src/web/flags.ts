// What the desktop's preload publishes, set for the browser. This module is
// main.tsx's first import, because ES modules evaluate in import order and
// lib/feature-flags reads window.featureFlags as it loads. Anything that
// imports it (the blob URL helpers, the handlers) must find these set
// (2026-10-12).
// Huddles in the browser (2026-12-01): on for everyone, and off where the
// deployment says so (VITE_WEB_HUDDLES=0). Firefox can't feed the microphone to
// the 16 kHz audio graph the call listens with, so it has none.
const huddles = import.meta.env.VITE_WEB_HUDDLES !== '0' && !/firefox/i.test(navigator.userAgent)
window.featureFlags = { spaces: true, localRuntime: false, webHuddles: huddles }
// The page has the bytes of a dropped file, never its path.
window.electronUtils = { getPathForFile: () => '', getZoomFactor: () => 1 }

export {}
