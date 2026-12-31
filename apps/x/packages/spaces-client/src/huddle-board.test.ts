import { describe, expect, it } from 'vitest';
import type { HuddleTurnRequest } from '@x/shared/dist/huddle.js';
import { boardMessage, talkerTurn } from './huddle-talker.js';
import { huddleTools } from './huddle-tools.js';
import { quickResult } from './huddle-live-results.js';

// The whiteboard in a GPT-Live huddle (2026-12-24, Arjun: "the agent can see it … and the agent can draw back").

const board = { name: 'Huddle with Atlas', summary: '- r1: rectangle (0, 0, 180 × 80) "Login"', image: 'data:image/png;base64,iVBORw0KGgo=' };
const input = (extra: Partial<HuddleTurnRequest> = {}): HuddleTurnRequest => ({ agentName: 'Atlas', briefing: '', lines: [{ who: 'you', text: 'Look at this and add a box for the API.' }], backend: true, ...extra });

describe('the backend sees the board', () => {
    it('shows its shapes and its picture after the transcript, before the handover note', () => {
        const turn = talkerTurn(input({ board }))!;
        const shown = turn.messages[turn.messages.length - 2]!;
        expect(shown.role).toBe('user');
        expect(Array.isArray(shown.content)).toBe(true);
        const parts = shown.content as Array<{ type: string; text?: string; image?: string; mediaType?: string }>;
        expect(parts[0]!.text).toContain('r1: rectangle');
        expect(parts[1]).toEqual({ type: 'image', image: board.image, mediaType: 'image/png' });
        expect(turn.system).toContain('draw_on_board');
    });

    it('is words alone with no picture, and says so when the board is empty', () => {
        expect(boardMessage({ name: 'B', summary: '' })).toEqual({ role: 'user', content: expect.stringContaining('the board is empty') });
    });

    it('is not shown without a board', () => {
        const turn = talkerTurn(input())!;
        expect(turn.messages.every((m) => typeof m.content === 'string')).toBe(true);
    });
});

describe('draw_on_board', () => {
    const setup = (withBoard: boolean) => {
        const events: Array<Record<string, unknown>> = [];
        const i = input(withBoard ? { board } : {});
        const tools = huddleTools({ input: i, lines: i.lines, emit: (e) => events.push(e) });
        return { tools, events, run: (args: object) => (tools.draw_on_board as unknown as { execute: (a: object) => Promise<string> }).execute(args) };
    };

    it('is there only while a board is open', () => {
        expect(setup(false).tools.draw_on_board).toBeUndefined();
        expect(setup(true).tools.draw_on_board).toBeDefined();
    });

    it('hands the shapes to the call to draw', async () => {
        const { run, events } = setup(true);
        const shapes = [{ kind: 'box', ref: 'api', text: 'API' }, { kind: 'arrow', from: 'r1', to: 'api' }];
        expect(await run({ shapes, label: 'the API box' })).toMatch(/^Drawn on the board: the API box/);
        expect(events).toEqual([{ type: 'draw', label: 'the API box', shapes }]);
    });

    it('draws nothing for an arrow with an end missing', async () => {
        const { run, events } = setup(true);
        expect(await run({ shapes: [{ kind: 'arrow', from: 'r1' }], label: 'x' })).toMatch(/every arrow needs from and to/);
        expect(events).toEqual([]);
    });

    it('is told to the voice as soon as it is drawn', () => {
        expect(quickResult({ id: '1', type: 'draw', label: 'the API box', shapes: [] })).toMatch(/Drew the API box on the whiteboard/);
    });
});
