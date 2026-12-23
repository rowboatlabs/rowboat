import { describe, expect, it } from 'vitest';
import { pickFlashLite, talkerTurn } from './huddle-talker.js';

// Who a thread or a task goes to (2026-12-20, Gagan: "it should know each agent, and whom to assign
// to, else it should ask ... say a confirmation that i have assigned this to 'x' agent").

const lines = [{ who: 'you' as const, text: 'Make a task to fix the login bug.' }];
const team = [{ id: 'A1', name: 'sparta-cloud', about: 'the Rowboat repo', mine: true }, { id: 'A2', name: 'QA Agent', about: 'tests the app' }];
const system = (opts: { backend?: boolean; manager?: boolean }) =>
    talkerTurn({ agentName: 'Atlas', briefing: '', lines, ...(opts.backend ? { backend: true } : {}), ...(opts.manager ? { team } : {}) })!.system;

describe('who it goes to', () => {
    it('with the manager, picks the agent whose work it is and asks when it can’t tell, never a default', () => {
        for (const backend of [false, true]) {
            const text = system({ backend, manager: true });
            expect(text).toContain('else the agent on the team whose work it plainly is');
            expect(text).toContain("don't guess and don't pick a default: ask them who should take it, and do nothing until they say");
        }
        const backend = system({ backend: true, manager: true });
        expect(backend).toContain('return the question for the voice to ask');
        // The old fallback is gone for work; a question still goes to their own coding agent.
        expect(backend).not.toContain("pick the person's own agent that works on the code");
    });

    it('in a call with one agent, gives it to that agent unless another is named', () => {
        for (const backend of [false, true]) expect(system({ backend })).toContain('else you, the agent they are on the call with');
    });

    it('never leaves a task unassigned by default, and says who it went to', () => {
        for (const opts of [{}, { backend: true }, { manager: true }, { backend: true, manager: true }]) {
            const text = system(opts);
            expect(text).toContain('A task with no assignee starts nothing, so never leave it out unless they say it is for anyone to take');
            expect(text).toContain('say who it went to, by name');
        }
    });
});

describe('pickFlashLite', () => {
    it('takes the newest Flash-Lite served, and nothing else', () => {
        expect(pickFlashLite(['google/gemini-3.8-flash', 'google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite'])).toBe('google/gemini-3.5-flash-lite');
        expect(pickFlashLite(['google/gemini-3.8-flash'])).toBeNull();
    });
});
