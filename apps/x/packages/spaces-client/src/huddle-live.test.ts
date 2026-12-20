import { describe, expect, it } from 'vitest';
import { liveHistory, liveInstructions, liveOpener, namesNote, withNames } from './huddle-live.js';

// A huddle on GPT-Live (2026-12-02): what the voice is told, and the
// conversation a call is started again with after the connection dropped.

describe('liveInstructions', () => {
    it('keeps the headings GPT-Live is tuned to read, and the briefing and names after them', () => {
        const text = liveInstructions('Atlas', 'Merged #1402 yesterday.', ['Priya', 'rowboat-x']);
        expect(text).toMatch(/^You are Atlas, an agent/);
        for (const heading of ['Backchannel policy:', 'Interruption policy:', 'Delegation policy:', 'Delegate to the backend when:', 'Do not delegate when:']) expect(text).toContain(heading);
        expect(text).toContain('Merged #1402 yesterday.');
        expect(text).toContain('Priya, rowboat-x');
        expect(text.indexOf('Briefing:')).toBeLessThan(text.indexOf('Priya'));
    });

    it('says so when there is no briefing yet', () => {
        expect(liveInstructions('', '')).toMatch(/You are the agent[\s\S]*Briefing:\n\(nothing yet\)$/);
    });
});

describe('names', () => {
    it('lists each name once, and adds nothing when there are none', () => {
        expect(namesNote(['Priya', ' Priya ', '', 'Atlas'])).toContain(': Priya, Atlas.');
        expect(namesNote([])).toBe('');
        expect(withNames('Brief.', [])).toBe('Brief.');
        expect(withNames('Brief.', ['Priya'])).toMatch(/^Brief\.\n\nNames that come up/);
    });
});

describe('liveHistory', () => {
    it('gives each line its role, ending on a note that it is the same call', () => {
        const items = liveHistory([
            { who: 'you', text: 'Is CI green?' },
            { who: 'agent', text: 'Let me check.' },
            { who: 'answer', text: 'Is CI green? — Yes.' },
        ], 'Done in this call already: Posted a message: Fix login.');
        expect(items.map((i) => i.role)).toEqual(['user', 'assistant', 'developer', 'developer']);
        expect(items[2]!.text).toBe('Answer from the full agent, already told: Is CI green? — Yes.');
        expect(items[3]!.text).toMatch(/same call going on[\s\S]*Call state now: Done in this call already: Posted a message/);
    });

    it('keeps the newest of a long call, within what GPT-Live takes', () => {
        const lines = Array.from({ length: 400 }, (_, i) => ({ who: 'you' as const, text: `Line ${i} ${'x'.repeat(100)}` }));
        const items = liveHistory(lines);
        expect(items.length).toBeLessThanOrEqual(128);
        expect(items.at(-2)!.text).toMatch(/^Line 399 /);
        expect(items.slice(0, -1).reduce((n, i) => n + i.text.length, 0)).toBeLessThanOrEqual(20_000);
    });
    // What the agent can reach (2026-12-03): app requests go to the full agent, and an app it lacks is said plainly.
    // 2026-12-10: an app the briefing doesn't list may be connected to the Space, so it is handed over, not refused.
    it('sends app lookups to the backend, which checks the Space’s apps first, and the full agent read-only', () => {
        const text = liveInstructions('Atlas', 'What you can reach: You are Hermes, hosted by Rowboat.');
        expect(text).toContain('anything in the apps it can reach ("What you can reach" in the briefing)');
        expect(text).toContain('"check my Gmail"');
        expect(text).toContain('hand over even for an app the briefing doesn\'t list');
        expect(text).not.toContain("say plainly it isn't connected to you");
        expect(text).toContain('A question to the full agent is read-only and private');
        expect(text).not.toContain('coding agent');
    });
    // Start afresh, fetch what it needs (2026-12-05, Gagan): the voice knows every lookup the backend has.
    it('hands over for anything in the Space, since the briefing carries none of it', () => {
        const text = liveInstructions('Atlas', '');
        expect(text).toContain('the latest messages here (or those since a date)');
        expect(text).toContain("The Space's own tasks, its calendar, its files, and who is in it.");
        expect(text).toContain('The briefing has none of it, so look it up rather than guess.');
        expect(text).not.toContain('use the briefing');
    });
    // "let it be normal greet and treat, tell about the last one after 1 or 2 convo" (2026-12-03).
    it('opens with a plain hello, and brings up the last huddle a turn or two later, only when there was one', () => {
        expect(liveOpener()).toMatch(/Say hi .* nothing about work yet/);
        expect(liveInstructions('Atlas', 'Who you are: Atlas.\n\nLast huddle: 3 days ago (2026-12-02), with 4 new messages here since.')).toContain('Your last huddle: once the hellos are done, after a turn or two of chat, hand over to look up what came of it');
        expect(liveInstructions('Atlas', 'Who you are: Atlas.\n\nLast huddle: none in the recent messages here.')).not.toContain('once the hellos are done');
        expect(liveInstructions('Atlas', 'Who you are: Atlas.')).not.toContain('once the hellos are done');
    });

    // 2026-12-19 (Arjun: "if I ask it to create a thread, it should probably create a thread in that
    // channel"): what is asked for is handed over and done in the Space, with no list to approve after.
    it('hands over to start a thread or make a task in the Space, and no longer holds work for after the call', () => {
        for (const manager of [false, true]) {
            const text = liveInstructions('Atlas', '', [], manager);
            expect(text).toContain('started from a Space');
            expect(text).toContain('start or create a thread, post or reply, make a task');
            expect(text).toContain('it is done in the Space the call was started from unless they name another place');
            expect(text).toContain('there is no list to approve after the call');
            expect(text).toContain('It is never how a thread or a piece of work is started');
            expect(text).not.toContain('Never start work during the call');
            expect(text).not.toMatch(/task list|on the list|review/i);
        }
    });

    // "see this convo is so dead" (2026-12-03): small talk gets a real answer, never a word or two.
    it('answers small talk like a person, and never with just a word or two', () => {
        const text = liveInstructions('Atlas', '');
        expect(text).toContain('Small talk is part of the call');
        expect(text).toContain('Never reply with just a word or two');
    });
});

// 2026-12-20 (Gagan: "it should know each agent, and whom to assign to, else it should ask ... say a
// confirmation that i have assigned this to 'x' agent").
describe('who a thread or a task goes to', () => {
    it('has the voice ask when the backend can’t tell, and say who it was assigned to', () => {
        const manager = liveInstructions('Rowboat', '', [], true);
        expect(manager).toContain('ask them who should take it, then hand over again with their answer');
        for (const text of [manager, liveInstructions('Atlas', '')]) expect(text).toContain('say where it went and who it was assigned to, by name');
    });
});
