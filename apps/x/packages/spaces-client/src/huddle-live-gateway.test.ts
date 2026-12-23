import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE, gatewayVoices, startGatewayCall, type GatewayEnd } from './huddle-live-gateway.js';

// GPT-Live through Rowboat's gateway (2026-12-02): the client side of the
// websocket service's /openai/live, against a fake socket.

class FakeSocket {
    static last: FakeSocket;
    readyState = 0;
    sent: string[] = [];
    closed = false;
    private listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
    constructor(public url: string, public protocols?: string | string[]) { FakeSocket.last = this; }
    addEventListener(type: string, fn: (event: { data?: unknown }) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
    send(data: string) { this.sent.push(data); }
    close() { this.closed = true; this.emit('close'); }
    emit(type: string, data?: unknown) { for (const fn of this.listeners.get(type) ?? []) fn({ data }); }
    say(message: unknown) { this.emit('message', JSON.stringify(message)); }
}

const start = (ends: GatewayEnd[] = []) => startGatewayCall({
    websocketApiUrl: 'https://ws.rowboat.test',
    token: 'jwt',
    start: { sdp: 'offer', instructions: 'Be brief.', voice: 'halo' },
    onEnd: (e) => ends.push(e),
    WebSocketImpl: FakeSocket,
});

describe('startGatewayCall', () => {
    it('opens /openai/live with the person’s token, sends the start, and resolves with the answer', async () => {
        const call = start();
        const ws = FakeSocket.last;
        expect(ws.url).toBe('wss://ws.rowboat.test/openai/live');
        expect(ws.protocols).toEqual(['bearer', 'jwt']);
        ws.emit('open');
        await new Promise((r) => setTimeout(r, 0));
        expect(JSON.parse(ws.sent[0]!)).toEqual({ type: 'start', sdp: 'offer', instructions: 'Be brief.', voice: 'halo' });
        ws.say({ type: 'answer', sessionId: 'live_1', sdp: 'answer' });
        const answered = await call;
        expect(answered).toMatchObject({ sessionId: 'live_1', sdp: 'answer' });
        answered.close();
        expect(ws.closed).toBe(true);
    });

    // Whose turn it is in a group (2026-12-23): asked on the call's own socket.
    it('asks for a decision only where the gateway takes them, and gives up on one that never comes', async () => {
        const answered = async (extra: object) => {
            const call = start();
            FakeSocket.last.emit('open');
            await new Promise((r) => setTimeout(r, 0));
            FakeSocket.last.say({ type: 'answer', sessionId: 'live_1', sdp: 'answer', ...extra });
            return call;
        };
        expect((await answered({})).decide).toBeUndefined();
        const call = await answered({ decisions: true });
        const ws = FakeSocket.last;
        const scores = call.decide!({ input: 'said', questions: ['Mimi?', 'Sparta?'] });
        expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ type: 'decide', id: 'd1', input: 'said', questions: ['Mimi?', 'Sparta?'] });
        ws.say({ type: 'decision', id: 'd1', scores: [0.1, 0.9] });
        expect(await scores).toEqual([0.1, 0.9]);
        vi.useFakeTimers();
        const never = call.decide!({ input: 'said', questions: ['Mimi?'] });
        await vi.advanceTimersByTimeAsync(2_000);
        vi.useRealTimers();
        expect(await never).toBeNull();
        call.close();
        expect(await call.decide!({ input: 'said', questions: ['Mimi?'] })).toBeNull();
    });

    it('opens the socket before the offer is ready, and sends the start once both are', async () => {
        let give: (s: { sdp: string; instructions: string }) => void = () => {};
        const call = startGatewayCall({
            websocketApiUrl: 'https://ws.rowboat.test', token: 'jwt', onEnd: () => {}, WebSocketImpl: FakeSocket,
            start: new Promise((resolve) => { give = resolve; }),
        });
        const ws = FakeSocket.last;
        ws.emit('open');
        await Promise.resolve();
        expect(ws.sent).toEqual([]);
        give({ sdp: 'offer', instructions: 'Be brief.' });
        await new Promise((r) => setTimeout(r, 0));
        expect(JSON.parse(ws.sent[0]!)).toEqual({ type: 'start', sdp: 'offer', instructions: 'Be brief.' });
        ws.say({ type: 'answer', sessionId: 'live_1', sdp: 'answer' });
        await expect(call).resolves.toMatchObject({ sessionId: 'live_1' });
    });

    it('closes a socket whose start never comes, having started nothing', async () => {
        const call = startGatewayCall({
            websocketApiUrl: 'https://ws.rowboat.test', token: 'jwt', onEnd: () => {}, WebSocketImpl: FakeSocket,
            start: Promise.reject(new Error('not wanted')),
        });
        const ws = FakeSocket.last;
        ws.emit('open');
        await expect(call).rejects.toThrow('not wanted');
        expect(ws.sent).toEqual([]);
        expect(ws.closed).toBe(true);
    });

    it('says what the gateway said when it couldn’t start, and suggests credits when the socket wouldn’t open', async () => {
        const busy = start();
        FakeSocket.last.emit('open');
        FakeSocket.last.say({ type: 'error', code: 'busy', message: 'GPT-Live is busy right now; try again in a minute.' });
        // The app's own words: nothing on screen names the voice's model.
        await expect(busy).rejects.toThrow('Voice is busy right now; try again in a minute.');
        const refusedByOpenAI = start();
        FakeSocket.last.emit('open');
        FakeSocket.last.say({ type: 'error', code: 'upstream', message: 'GPT-Live couldn’t start the call (500).' });
        await expect(refusedByOpenAI).rejects.toThrow('The huddle’s voice couldn’t start. Try again in a minute.');
        const refused = start();
        FakeSocket.last.emit('error');
        await expect(refused).rejects.toThrow(/out of Rowboat credits/);
    });

    it('tells the call when the gateway is ending it and why, and counts a socket gone without a word as lost', async () => {
        const ends: GatewayEnd[] = [];
        const call = start(ends);
        const ws = FakeSocket.last;
        ws.emit('open');
        ws.say({ type: 'answer', sessionId: 'live_1', sdp: 'answer' });
        await call;
        ws.say({ type: 'closing', reason: 'credits' });
        ws.say({ type: 'closed', reason: 'credits' });
        ws.emit('close');
        expect(ends).toEqual([{ reason: 'credits', final: false }, { reason: 'credits', final: true }]);

        const lost: GatewayEnd[] = [];
        const other = start(lost);
        FakeSocket.last.emit('open');
        FakeSocket.last.say({ type: 'answer', sessionId: 'live_2', sdp: 'answer' });
        await other;
        FakeSocket.last.emit('close');
        expect(lost).toEqual([{ reason: 'connection_lost', final: true }]);
    });

    it('says when the gateway is restarting, so the call is started again', async () => {
        const ends: GatewayEnd[] = [];
        const call = start(ends);
        const ws = FakeSocket.last;
        ws.emit('open');
        ws.say({ type: 'answer', sessionId: 'live_1', sdp: 'answer' });
        await call;
        ws.say({ type: 'closing', reason: 'restart' });
        ws.say({ type: 'closed', reason: 'restart' });
        ws.emit('close');
        expect(ends).toEqual([{ reason: 'restart', final: false }, { reason: 'restart', final: true }]);
    });

    it('hears nothing more once hung up', async () => {
        const ends: GatewayEnd[] = [];
        const call = start(ends);
        FakeSocket.last.emit('open');
        FakeSocket.last.say({ type: 'answer', sessionId: 'live_1', sdp: 'answer' });
        (await call).close();
        expect(ends).toEqual([]);
    });
});

describe('voices', () => {
    it('starts every agent on Meridian, and lists the nine built-in voices', () => {
        expect(DEFAULT_VOICE).toBe('meridian');
        const { voices, defaults } = gatewayVoices([{ id: 'A1' }, { id: 'A2' }]);
        expect(voices).toHaveLength(9);
        expect(voices[3]).toEqual({ id: 'halo', label: 'Halo', note: 'British, feminine' });
        expect(defaults).toEqual({ A1: 'meridian', A2: 'meridian' });
    });
});
