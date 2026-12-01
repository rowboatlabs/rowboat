import type { spaces } from '@x/shared'
import { HUDDLE_TITLE_PREFIX } from '@x/shared/dist/huddle-tasks.js'

// A huddle's thread is a Session whose title starts "Huddle with <agent>"
// (2026-11-25, the user: "we need a huddle tag just like the session tag").
// Read from the title so the server needs no new field for the beta.
export { HUDDLE_TITLE_PREFIX }

export function isHuddleSession(session: spaces.Message['session']): boolean {
    return !!session?.title.startsWith(HUDDLE_TITLE_PREFIX)
}
