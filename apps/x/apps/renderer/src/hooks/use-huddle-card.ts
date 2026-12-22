import { useMemo } from 'react'
import type { spaces } from '@x/shared'
import { isHuddleWarm } from '@x/spaces-client/dist/huddle-ask.js'
import { parseHuddleQuestion, parseHuddleRecap, type HuddleCardContent } from '@/lib/huddle-message'

/** The card for a huddle's message, or null for any other message. */
export function useHuddleCard(message: Pick<spaces.Message, 'body' | 'session'> | null | undefined): HuddleCardContent | null {
    const body = message?.body ?? ''
    const session = message?.session
    return useMemo(() => {
        if (isHuddleWarm(body)) return { kind: 'started' }
        const recap = parseHuddleRecap({ body, ...(session ? { session } : {}) })
        if (recap) return { kind: 'recap', recap }
        const question = parseHuddleQuestion(body)
        return question ? { kind: 'question', question } : null
    }, [body, session])
}
