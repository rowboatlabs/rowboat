import type { HuddleLine } from '@x/shared/dist/huddle.js'

/** What came back from a question to the agent. `from`: who answered, in a call with the manager. */
export type HuddleAnswer = { id: string; question: string; state: 'answered' | 'failed'; text: string; from?: string }

/** An answer as the transcript keeps it. */
export const answerLine = (a: Pick<HuddleAnswer, 'question' | 'state' | 'text' | 'from'>): HuddleLine =>
    ({ who: 'answer', text: `${a.from ? `${a.from}, on ` : ''}${a.question} — ${a.state === 'failed' ? `couldn’t check: ${a.text}` : a.text}` })
