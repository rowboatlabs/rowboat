import { describe, expect, it } from 'vitest'
import { dueNudge, nextLine, QUICK_LINES, wantsReply, type QuickKind } from './huddle-quick.js'

describe('wantsReply', () => {
    it.each([
        'Why does the pane flicker?', 'can you look at the login code', 'So what did you do yesterday', 'Tell me about the PR.',
        'Atlas, the pane is broken', 'hey Atlas', 'I shipped the fix. Could you check the icons', 'I want you to look at it', 'Okay, how long will it take',
        'Please file an issue for that.', 'Is that on web too', 'What’s broken',
    ])('%s', (text) => expect(wantsReply(text, 'Atlas')).toBe(true))

    it.each([
        'Yesterday I mostly did reviews.', 'I shipped the refresh fix', 'Yeah.', '', 'The pane flickers when I resize it.',
        'I asked what the plan was. Then I merged it.', 'So, um', 'The atlas page is done',
    ])('not: %s', (text) => expect(wantsReply(text, 'Atlas')).toBe(false))

    it('takes a name with regex characters as plain text', () => {
        expect(wantsReply('A+ (bot) hello', 'A+ (bot)')).toBe(false)
        expect(wantsReply('C.J hello', 'C.J')).toBe(true)
        expect(wantsReply('CXJ hello', 'C.J')).toBe(false)
    })
})

describe('dueNudge', () => {
    it('is due at 8 s, 25 s, then every 30 s', () => {
        expect(dueNudge(0, 0, 7_999)).toBeNull()
        expect(dueNudge(0, 0, 8_000)).toBe('looking')
        expect(dueNudge(0, 1, 24_000)).toBeNull()
        expect(dueNudge(0, 1, 25_000)).toBe('long')
        expect(dueNudge(0, 2, 54_000)).toBeNull()
        expect(dueNudge(0, 2, 55_000)).toBe('long')
        expect(dueNudge(0, 3, 85_000)).toBe('long')
    })
})

describe('nextLine', () => {
    it('takes each ready line in turn, and nothing when none is', () => {
        const used = new Map<QuickKind, number>()
        const said = Array.from({ length: 5 }, () => nextLine('ack', used, () => true))
        expect(said.slice(0, 4)).toEqual(QUICK_LINES.ack)
        expect(said[4]).toBe(QUICK_LINES.ack[0])
        expect(nextLine('failed', used, () => false)).toBeNull()
    })
})
