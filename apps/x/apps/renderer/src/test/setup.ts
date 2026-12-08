import '@testing-library/jest-dom/vitest'

// What jsdom lacks and the kit's parts measure with (2026-12-08): Radix places
// a tooltip or a popover with a ResizeObserver, and cmdk scrolls the active
// item into view. Tests that stub these themselves still do.
// A test in the node environment has no DOM at all.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}
