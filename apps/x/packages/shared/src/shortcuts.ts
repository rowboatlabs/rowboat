// The app's keyboard shortcuts, in one place (2026-12-12, "controls" in rowboat).
// The menu bar (apps/main/src/menu.ts) takes its accelerators from here, and the
// renderer binds, shows and lists them from here (lib/shortcuts.ts): ⌘1–⌘9 were
// written once in the menu and again in the renderer, and drifted (⌘4 opened Todo
// from the menu and the whiteboard in a space).
//
// A chord is its modifiers, then its key: 'mod' is ⌘ on macOS and Ctrl elsewhere.
// A shortcut that differs by platform gives both.

export type Chord = readonly string[]
type Entry = Chord | { readonly mac: Chord; readonly other: Chord }

export const SHORTCUTS = {
    newChat: ['mod', 'N'],
    newNote: ['mod', 'shift', 'N'],
    // Capture a to-do from anywhere (2026-12-22, sprint T4): a small box, not a trip to Home.
    quickAddTodo: ['mod', 'shift', 'T'],
    // Today's scratch note (2026-12-23, sprint B5): J for journal, opened from anywhere,
    // and D for daily: a line added to it from anywhere, in a small box, as ⌘⇧T is for a to-do.
    openDailyNote: ['mod', 'shift', 'J'],
    captureDailyNote: ['mod', 'shift', 'D'],
    search: ['mod', 'K'],
    // Find on the open page, as Finder and Drive find a file (2026-12-21, Gagan in rowboat: "use a
    // diff shortcut for search on files cause cmd k is for the whole space"). ⌘K searches everything.
    findInPage: ['mod', 'F'],
    settings: ['mod', ','],
    // The open view's sidebar, Spaces or Local (2026-11-13).
    toggleSidebar: ['mod', 'B'],
    // The chat beside the open page (the View menu's Toggle Chat Sidebar).
    toggleChat: ['mod', 'L'],
    // A space's whiteboard (B for board; it was ⌘4, which is Todo, until 2026-12-10).
    toggleWhiteboard: ['mod', 'shift', 'B'],
    // A note's backlinks and unlinked mentions (2026-12-22, sprint B4): L for links, beside ⌘L's chat.
    toggleBacklinks: ['mod', 'shift', 'L'],
    undo: ['mod', 'Z'],
    redo: ['mod', 'shift', 'Z'],
    zoomIn: ['mod', 'Plus'],
    zoomOut: ['mod', '-'],
    zoomReset: ['mod', '0'],
    // Back and forward: the Go menu on the desktop, the browser's own on the web.
    goBack: { mac: ['mod', '['], other: ['alt', 'Left'] },
    goForward: { mac: ['mod', ']'], other: ['alt', 'Right'] },
    // The Go menu, in the sidebar's order, top to bottom.
    assistant: ['mod', '1'],
    email: ['mod', '2'],
    meetings: ['mod', '3'],
    todo: ['mod', '4'],
    brain: ['mod', '5'],
    projects: ['mod', '6'],
    agents: ['mod', '7'],
    apps: ['mod', '8'],
    spaces: ['mod', '9'],
} as const satisfies Record<string, Entry>

export type ShortcutId = keyof typeof SHORTCUTS

/** The chord for this platform. */
export function chordFor(id: ShortcutId, isMac: boolean): Chord {
    const entry: Entry = SHORTCUTS[id]
    return 'mac' in entry ? (isMac ? entry.mac : entry.other) : entry
}

const ELECTRON: Record<string, string> = { mod: 'CmdOrCtrl', shift: 'Shift', alt: 'Alt' }

/** Electron's accelerator string for a shortcut: "CmdOrCtrl+Shift+N", "Alt+Left". */
export function accelerator(id: ShortcutId, isMac: boolean): string {
    const chord = chordFor(id, isMac)
    // The Go menu's back and forward are ⌘[ and ⌘] on a Mac, never Ctrl.
    return chord.map((key) => (key === 'mod' && 'mac' in (SHORTCUTS[id] as Entry) ? (isMac ? 'Cmd' : 'Ctrl') : ELECTRON[key] ?? key)).join('+')
}

/**
 * Whether a keydown is this chord: its modifiers exactly, and its key. 'mod' is
 * either ⌘ or Ctrl on every platform, as the app's handlers always took it: only
 * the label differs by platform. (A platform's own chord, as for back and
 * forward, comes from chordFor.)
 */
export function matchesChord(event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, chord: Chord): boolean {
    const wants = new Set(chord.slice(0, -1))
    const key = chord[chord.length - 1]!
    if ((event.metaKey || event.ctrlKey) !== wants.has('mod')) return false
    if (event.shiftKey !== wants.has('shift') || event.altKey !== wants.has('alt')) return false
    const pressed = event.key === '+' || event.key === '=' ? 'Plus' : event.key === 'ArrowLeft' ? 'Left' : event.key === 'ArrowRight' ? 'Right' : event.key
    return pressed.toLowerCase() === key.toLowerCase()
}
