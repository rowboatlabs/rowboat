import type { spaces } from '@x/shared'

// A huddle's thread is a Session whose title starts "Huddle with <agent>"
// (2026-11-25, the user: "we need a huddle tag just like the session tag").
// Read from the title so the server needs no new field for the beta.
export const HUDDLE_TITLE_PREFIX = 'Huddle with '

export function isHuddleSession(session: spaces.Message['session']): boolean {
    return !!session?.title.startsWith(HUDDLE_TITLE_PREFIX)
}
