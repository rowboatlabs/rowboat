import { describe, expect, it } from 'vitest';
import { buildGroupBriefing, huddleGroupName, huddleGroupTeam } from './huddle-briefing.js';
import { MAX_ROOM, cutLine, roomParts, roomVoices, sayLine, taskAgent } from './huddle-room.js';
import { talkerTurn } from './huddle-talker.js';

// A group huddle (2026-12-17), a room since 2026-12-20: several agents on one call, each with its own voice.

const agents = [
    { id: 'A1', name: 'ios-parity agent', briefing: 'Who you are: ios-parity agent, keeps iOS level. Your instructions: be brief.\n\nWhat you can reach: GitHub.' },
    { id: 'A2', name: 'mimi', briefing: 'Who you are: mimi.\n\nWhat you can reach: nothing.', owner: 'Gagan' },
];
const team = huddleGroupTeam(agents);
const [ios, mimi] = [team[0]!, team[1]!];
const said = (text: string, from = ios) => roomParts(team, text, from).map((p) => [p.speaker.id, p.text]);

describe('a group huddle', () => {
    it('names the call, and briefs on each agent rather than to it', () => {
        expect(huddleGroupName([{ name: 'Atlas' }, { name: 'Nova' }, { name: 'Sparta' }])).toBe('Atlas, Nova and Sparta');
        expect(team[1]).toEqual({ id: 'A2', name: 'mimi', about: 'mimi.' });
        const brief = buildGroupBriefing(agents);
        expect(brief).toContain('## ios-parity agent\nWho it is: ios-parity agent');
        expect(brief).toContain("## mimi (Gagan's)");
        expect(brief).not.toContain('Who you are');
    });

    it('reads a script as who says what, across sentences', () => {
        expect(said('[mimi] I would start with offline.')).toEqual([['A2', 'I would start with offline.']]);
        expect(said('It loses drafts.', mimi)).toEqual([['A2', 'It loses drafts.']]);
        expect(said('Sure [Mimi]: What breaks? [ios parity agent] Push taps.')).toEqual([['A1', 'Sure'], ['A2', 'What breaks?'], ['A1', 'Push taps.']]);
    });

    it('never speaks for the person, reads out a tag, or says SILENT', () => {
        expect(said('[mimi] Offline? [You] Yes, do it.')).toEqual([['A2', 'Offline?']]);
        expect(said('[laughs] Fair.')).toEqual([['A1', 'Fair.']]);
        expect(said('[mimi] SILENT')).toEqual([]);
    });

    it('gives every agent a voice of its own, the same one each time', () => {
        const ids = ['a', 'b', 'c', 'd', 'e'].slice(0, MAX_ROOM).map((id) => ({ id, name: id }));
        expect(new Set(roomVoices(ids).values()).size).toBe(MAX_ROOM);
        expect(roomVoices([ids[2]!]).get('c')).toBe(roomVoices([ids[2]!]).get('c'));
    });

    it('writes each sentence as it sounds, and keeps only what was said before a cut', () => {
        let lines = sayLine([{ who: 'you', text: 'Talk it over.' }], mimi, 'Offline first.');
        lines = sayLine(lines, mimi, 'It loses drafts every single day.');
        lines = sayLine(lines, ios, 'Push taps are worse.');
        expect(lines.map((l) => [l.speaker?.name, l.text])).toEqual([[undefined, 'Talk it over.'], ['mimi', 'Offline first. It loses drafts every single day.'], ['ios-parity agent', 'Push taps are worse.']]);
        expect(cutLine(lines.slice(0, 2), 'It loses drafts every single day.', 1000)[1]!.text).toBe('Offline first. It loses…');
    });

    it('gives a task to the agent who answered the words it came from', () => {
        const lines = [
            { who: 'you' as const, text: 'Fix the push taps please.' }, { who: 'agent' as const, text: 'On it.', speaker: ios },
            { who: 'you' as const, text: 'And redraw the empty state.' }, { who: 'agent' as const, text: 'Mine.', speaker: mimi },
        ];
        expect(taskAgent(lines, 'redraw the empty state')).toBe('A2');
        expect(taskAgent(lines, 'fix the push taps')).toBe('A1');
        expect(taskAgent(lines, 'something nobody said')).toBeNull();
    });

    it('asks the talker for a script, with who said what and room for a back-and-forth', () => {
        const turn = talkerTurn({ agentName: 'both', briefing: 'brief', lines: [{ who: 'you', text: 'Hi' }, { who: 'agent', text: 'Hey.', speaker: mimi }, { who: 'you', text: 'Talk it over.' }], team, focus: 'A2', expect: 'reply' })!;
        expect(turn.system).toMatch(/^You write what the agents say on a live voice call/);
        expect(turn.messages[1]).toEqual({ role: 'assistant', content: '[mimi] Hey.' });
        expect(turn.messages.some((m) => m.content.includes('They were last talking to mimi.'))).toBe(true);
        const one = talkerTurn({ agentName: 'Atlas', briefing: 'brief', lines: [{ who: 'you', text: 'Hi' }] })!;
        expect(turn.maxTokens).toBeGreaterThan(one.maxTokens);
        expect(one.system).toMatch(/^You are Atlas, an agent/);
        expect(talkerTurn({ agentName: 'Manager', briefing: 'brief', lines: [{ who: 'you', text: 'hi' }], team })!.system).toMatch(/^You are Manager, the manager/);
    });
});
