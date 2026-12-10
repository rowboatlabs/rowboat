import { Headphones, MessageCircle, MessagesSquare, SquareTerminal, type LucideIcon } from 'lucide-react'

/**
 * One glyph per kind of thread (2026-12-10, Gagan in rowboat: "better icons"),
 * shared by the rows, the filter chips that name the kinds, the empty states and
 * "Make this a session", so a kind looks the same everywhere. A session is a
 * terminal: mostly an agent's working session, and a square reads apart from the
 * bubbles at 18px (the stopwatch read as a timer, the bolt as nothing in particular).
 * A huddle keeps the headphones of the button that starts one.
 */
export const THREAD_KIND_ICON = {
    thread: MessageCircle,
    named: MessagesSquare,
    session: SquareTerminal,
    huddle: Headphones,
} as const satisfies Record<string, LucideIcon>
