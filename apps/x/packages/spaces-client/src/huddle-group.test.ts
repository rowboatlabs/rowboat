import { describe, expect, it } from 'vitest';
import { buildGroupBriefing, huddleGroupName, huddleGroupTeam } from './huddle-briefing.js';
import { liveInstructions } from './huddle-live.js';
import { talkerTurn } from './huddle-talker.js';

// A group huddle (2026-12-17): several of the person's agents on one call, one in focus at a time.

const agents = [
    { id: 'A1', name: 'Atlas', briefing: 'Who you are: Atlas, works on the Rowboat repo. Your instructions: be brief.\n\nWhat you can reach: GitHub.' },
    { id: 'A2', name: 'Nova', briefing: 'Who you are: Nova.\n\nWhat you can reach: nothing.', owner: 'Gagan' },
];

describe('a group huddle', () => {
    it('names the call after its agents', () => {
        expect(huddleGroupName([{ name: 'Atlas' }, { name: 'Nova' }])).toBe('Atlas and Nova');
        expect(huddleGroupName([{ name: 'Atlas' }, { name: 'Nova' }, { name: 'Sparta' }])).toBe('Atlas, Nova and Sparta');
    });

    it('makes a team of the picked agents, the person’s own marked', () => {
        expect(huddleGroupTeam(agents)).toEqual([
            { id: 'A1', name: 'Atlas', about: 'Atlas, works on the Rowboat repo. Your instructions: be brief.', mine: true },
            { id: 'A2', name: 'Nova', about: 'Nova.' },
        ]);
    });

    it('briefs the voice on each agent, about it rather than to it', () => {
        const brief = buildGroupBriefing(agents);
        expect(brief).toMatch(/^On this call: Atlas and Nova/);
        expect(brief).toContain('## Atlas\nWho it is: Atlas');
        expect(brief).toContain('Its instructions: be brief.');
        expect(brief).toContain("## Nova (Gagan's)\nWho it is: Nova.\n\nWhat it can reach: nothing.");
        expect(brief).not.toContain('Who you are');
    });

    it('tells the voice it speaks as the agent in focus', () => {
        const text = liveInstructions('Atlas and Nova', 'brief', [], 'group');
        expect(text).toMatch(/^You are the voice of several of the person's agents/);
        expect(text).toContain('Focus: speak only as the agent in focus');
        expect(text).not.toContain('let me ask the team');
    });

    it('tells the backend who is in focus on every turn', () => {
        const team = huddleGroupTeam(agents);
        const turn = talkerTurn({ agentName: 'Atlas and Nova', briefing: 'brief', lines: [{ who: 'you', text: 'Nova, anything new?' }], backend: true, team, focus: 'A2' })!;
        expect(turn.system).toMatch(/^You work behind the voice of several of the person's agents/);
        expect(turn.messages.some((m) => m.content.includes('They are talking to Nova.'))).toBe(true);
        const managed = talkerTurn({ agentName: 'Manager', briefing: 'brief', lines: [{ who: 'you', text: 'hi' }], backend: true, team })!;
        expect(managed.system).toMatch(/^You work behind the voice of Manager, the manager/);
    });
});
