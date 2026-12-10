import { Headphones, MessageCircle, MessagesSquare, Zap, type LucideIcon } from 'lucide-react'

/**
 * One glyph per kind of thread (2026-12-10, Gagan in rowboat: "better icons"),
 * shared by the rows, the filter chips that name the kinds, the empty states and
 * "Make this a session", so a kind looks the same everywhere. A session is a bolt,
 * work someone starts and ends (the stopwatch read as a timer); a huddle keeps the
 * headphones of the button that starts one.
 */
export const THREAD_KIND_ICON = {
    thread: MessageCircle,
    named: MessagesSquare,
    session: Zap,
    huddle: Headphones,
} as const satisfies Record<string, LucideIcon>
