import type { spaces } from '@x/shared'
import { HUDDLE_TITLE_PREFIX, isHuddleSessionMark } from '@x/shared/dist/huddle-tasks.js'

// A huddle's thread is a Session of kind huddle (2026-12-24, Harbor's
// SessionMark.kind); before that, one whose title starts "Huddle with <agent>"
// (2026-11-25, the user: "we need a huddle tag just like the session tag"),
// which is still read for an older Harbor.
export { HUDDLE_TITLE_PREFIX }

export function isHuddleSession(session: spaces.Message['session']): boolean {
    return isHuddleSessionMark(session)
}
