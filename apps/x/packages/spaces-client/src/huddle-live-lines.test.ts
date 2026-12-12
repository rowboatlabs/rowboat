import { describe, expect, it } from 'vitest'
import { LiveTranscript } from './huddle-live-lines.js'

describe('LiveTranscript', () => {
    it('keeps a speaker’s pieces on one line, as they were sent', () => {
        const t = new LiveTranscript()
        t.add('you', 'I fixed', 0, 400)
        t.add('you', ' the login', 400, 900)
        t.add('you', ' bug.', 900, 1100)
        expect(t.lines).toEqual([{ who: 'you', text: 'I fixed the login bug.' }])
    })

    it('starts a new line after a long pause, or when the other side took a turn after them', () => {
        const t = new LiveTranscript()
        t.add('you', 'Morning.', 0, 600)
        t.add('agent', 'Morning! What got done?', 900, 2400)
        t.add('you', ' The search page.', 2600, 3500)
        t.add('you', ' Also docs.', 6000, 6800)
        expect(t.final()).toEqual([
            { who: 'you', text: 'Morning.' },
            { who: 'agent', text: 'Morning! What got done?' },
            { who: 'you', text: 'The search page.' },
            { who: 'you', text: 'Also docs.' },
        ])
    })

    it('starts a new line after a quick reply too, when it was a real turn', () => {
        const t = new LiveTranscript()
        t.add('you', 'Morning.', 0, 600)
        t.add('agent', 'Hey, good morning.', 700, 1500)
        t.add('you', ' What’s new?', 1600, 2200)
        expect(t.final().map((l) => l.text)).toEqual(['Morning.', 'Hey, good morning.', 'What’s new?'])
    })

    it('keeps their line going through an "mm-hm" said over them', () => {
        const t = new LiveTranscript()
        t.add('you', 'The deploy broke because', 0, 1500)
        t.add('agent', 'Mm-hm.', 1600, 1900)
        t.add('you', ' the env var was missing.', 1700, 3000)
        expect(t.final()).toEqual([
            { who: 'you', text: 'The deploy broke because the env var was missing.' },
            { who: 'agent', text: 'Mm-hm.' },
        ])
    })

    it('puts the agent’s words after an answer on a new line', () => {
        const t = new LiveTranscript()
        t.add('agent', 'Let me check.', 0, 800)
        t.addAnswer('Is CI green? — Yes, all green.', 900)
        t.add('agent', ' It’s all green.', 1000, 1800)
        expect(t.final().map((l) => l.who)).toEqual(['agent', 'answer', 'agent'])
    })

    it('drops empty pieces and reports the line being said', () => {
        const t = new LiveTranscript()
        expect(t.add('you', '', 0, 0)).toBe(false)
        expect(t.add('you', '  ', 0, 100)).toBe(false)
        t.add('you', 'Hey', 100, 300)
        expect(t.openLine('you')).toEqual({ text: 'Hey', endMs: 300 })
        expect(t.openLine('agent')).toBeNull()
    })
})
