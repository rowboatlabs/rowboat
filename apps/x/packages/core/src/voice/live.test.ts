import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Huddles on GPT-Live (2026-12-02): the key is read in the main process and
// the call is started there; the window only sees the connection answer.

const h = vi.hoisted(() => ({ dir: '', signedIn: false, liveVoice: false }));
vi.mock('../config/config.js', () => ({ get WorkDir() { return h.dir; } }));
vi.mock('../account/account.js', () => ({ isSignedIn: async () => h.signedIn }));
vi.mock('../auth/tokens.js', () => ({ getAccessToken: async () => 'jwt' }));
vi.mock('../config/remote-config.js', () => ({ getRemoteConfig: async () => ({ websocketApiUrl: 'https://ws.rowboat.test', liveVoice: h.liveVoice }) }));

// The gateway's socket, faked: it answers a start with a call, or refuses.
const g = vi.hoisted(() => ({ sockets: [] as Array<{ url: string; protocols: unknown; sent: string[]; closed: boolean; say: (m: unknown) => void; close: () => void }>, refuse: false }));
class FakeGatewaySocket {
    readyState = 1;
    sent: string[] = [];
    private listeners = new Map<string, Array<(e: { data?: unknown }) => void>>();
    constructor(public url: string, public protocols: unknown) {
        g.sockets.push(this);
        setTimeout(() => (g.refuse ? this.emit('error') : this.emit('open')), 0);
    }
    addEventListener(type: string, fn: (e: { data?: unknown }) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
    send(data: string) {
        this.sent.push(data);
        if (JSON.parse(data).type === 'start') setTimeout(() => this.say({ type: 'answer', sessionId: 'live_gw', sdp: 'gateway answer' }), 0);
    }
    closed = false;
    close() { this.closed = true; this.emit('close'); }
    say(message: unknown) { this.emit('message', JSON.stringify(message)); }
    emit(type: string, data?: unknown) { for (const fn of this.listeners.get(type) ?? []) fn({ data }); }
}

let live: typeof import('./live.js');
let calls: Array<{ url: string; init: RequestInit }> = [];
let reply: () => Response = () => new Response('{}');

const writeConfig = (config: unknown) => fs.writeFile(path.join(h.dir, 'config', 'openai-live.json'), JSON.stringify(config));

beforeEach(async () => {
    h.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'huddle-live-'));
    await fs.mkdir(path.join(h.dir, 'config'));
    calls = [];
    h.signedIn = false;
    h.liveVoice = false;
    g.sockets = [];
    g.refuse = false;
    vi.stubGlobal('WebSocket', FakeGatewaySocket);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return reply();
    }));
    vi.resetModules();
    live = await import('./live.js');
});
afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(h.dir, { recursive: true, force: true });
});

describe('liveAvailability', () => {
    it('is off without a key, or with the placeholder still in', async () => {
        expect(await live.liveAvailability()).toEqual({ available: false });
        await writeConfig({ apiKey: 'PASTE_YOUR_OPENAI_KEY_HERE' });
        expect(await live.liveAvailability()).toEqual({ available: false });
    });

    it('is on with a key, on GPT-Live 1.1, with a voice only when one is set for every agent', async () => {
        await writeConfig({ apiKey: 'sk-test' });
        expect(await live.liveAvailability()).toEqual({ available: true, via: 'local', model: 'gpt-live-1.1' });
        await writeConfig({ apiKey: 'sk-test', voice: 'meridian' });
        expect(await live.liveAvailability()).toMatchObject({ voice: 'meridian' });
    });
});

describe('liveVoices', () => {
    it('offers OpenAI’s nine and the config’s made voices, with each agent’s default', async () => {
        expect(await live.liveVoices([{ id: 'A1', name: 'Atlas' }])).toEqual({ voices: [], defaults: {} });
        await writeConfig({ apiKey: 'sk-test', voices: { Scout: 'voice_mine' } });
        const { voices, defaults } = await live.liveVoices([{ id: 'A1', name: 'Atlas' }, { id: 'A2', name: 'Scout' }]);
        expect(voices.map((v) => v.id)).toEqual([...live.AGENT_VOICES, 'voice_mine'])
        expect(voices[3]).toEqual({ id: 'halo', label: 'Halo', note: 'British, feminine' });
        expect(defaults).toEqual({ A1: live.voiceFor({ voices: {} }, { id: 'A1', name: 'Atlas' }), A2: 'voice_mine' });
    });
});

describe('voiceFor', () => {
    const atlas = { id: 'A1', name: 'Atlas' };
    it('starts every agent on Meridian when no voice was picked (2026-12-10)', () => {
        const voices = ['A1', 'A2', 'A3'].map((id) => live.voiceFor({ voices: {} }, { id, name: id }));
        expect(voices).toEqual(['meridian', 'meridian', 'meridian']);
        expect(live.voiceFor({ voices: {} })).toBe('meridian');
    });

    it('uses the config: one voice for all, one per agent by id or name, and a made voice by its id', () => {
        expect(live.voiceFor({ voice: 'halo', voices: {} }, atlas)).toBe('halo');
        expect(live.voiceFor({ voice: 'halo', voices: { Atlas: 'stone' } }, atlas)).toBe('stone');
        expect(live.voiceFor({ voices: { A1: 'voice_123' } }, atlas)).toEqual({ id: 'voice_123' });
    });
});

describe('startLiveSession', () => {
    it('posts the offer with the key and our own delegation, and returns the answer', async () => {
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer' } }), { status: 201 });
        const out = await live.startLiveSession({ sdp: 'offer', instructions: 'Be brief.', agent: { id: 'A1', name: 'Atlas' } });
        const voice = live.voiceFor({ voices: {} }, { id: 'A1', name: 'Atlas' });
        expect(out).toEqual({ sessionId: 'live_1', sdp: 'answer', model: 'gpt-live-1.1', voice, via: 'local' });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.url).toBe('https://api.openai.com/v1/live/sessions');
        expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
        expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
            session: { model: 'gpt-live-1.1', instructions: 'Be brief.', audio: { output: { voice } }, delegation: { type: 'client' } },
            transport: { type: 'webrtc', sdp: 'offer' },
        });
    });

    it('starts a dropped call again with the conversation so far, the agent’s lines as its own output', async () => {
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ session: { id: 'live_2' }, transport: { type: 'webrtc', sdp: 'answer' } }), { status: 201 });
        await live.startLiveSession({ sdp: 'offer', instructions: '', history: [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Hey' }, { role: 'developer', text: 'Same call.' }] });
        expect(JSON.parse(calls[0]!.init.body as string).session.input).toEqual([
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hey' }] },
            { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Same call.' }] },
        ]);
    });

    it('speaks with the voice picked before the call, and ignores one GPT-Live doesn’t have', async () => {
        await writeConfig({ apiKey: 'sk-test', voices: { Atlas: 'voice_mine' } });
        reply = () => new Response(JSON.stringify({ session: { id: 'live_3' }, transport: { type: 'webrtc', sdp: 'answer' } }), { status: 201 });
        const voiceOf = (n: number) => JSON.parse(calls[n]!.init.body as string).session.audio.output.voice;
        expect((await live.startLiveSession({ sdp: 'offer', instructions: '', agent: { id: 'A1', name: 'Atlas' }, voice: 'halo' })).voice).toBe('halo');
        expect(voiceOf(0)).toBe('halo');
        await live.startLiveSession({ sdp: 'offer', instructions: '', agent: { id: 'A1', name: 'Atlas' }, voice: 'voice_mine' });
        expect(voiceOf(1)).toEqual({ id: 'voice_mine' });
        // Not a voice it has, nor one the config made: the agent's own.
        await live.startLiveSession({ sdp: 'offer', instructions: '', agent: { id: 'A1', name: 'Atlas' }, voice: 'voice_someone_elses' });
        expect(voiceOf(2)).toEqual({ id: 'voice_mine' });
    });

    it("says what OpenAI said when it refuses, and never calls out without a key", async () => {
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow(/Huddles need a Rowboat sign-in, or an OpenAI key/);
        expect(calls).toHaveLength(0);
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ error: { message: 'No access to gpt-live-1.1' } }), { status: 403 });
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow('The huddle’s voice couldn’t start (403): No access to gpt-live-1.1');
    });
});

// Rowboat's gateway (2026-12-02): signed in, and it serves GPT-Live.
describe('through the gateway', () => {
    const atlas = { id: 'A1', name: 'Atlas' };

    it('is used when signed in and the gateway serves GPT-Live, even with a local key', async () => {
        await writeConfig({ apiKey: 'sk-test' });
        h.signedIn = true;
        expect((await live.liveAvailability()).via).toBe('local');
        h.liveVoice = true;
        expect(await live.liveAvailability()).toEqual({ available: true, via: 'rowboat', model: 'gpt-live-1.1' });
        const out = await live.startLiveSession({ sdp: 'offer', instructions: 'Be brief.', agent: atlas, voice: 'halo', history: [{ role: 'user', text: 'Hi' }] });
        expect(out).toEqual({ sessionId: 'live_gw', sdp: 'gateway answer', model: 'gpt-live-1.1', voice: 'halo', via: 'rowboat' });
        expect(calls).toHaveLength(0);
        expect(g.sockets[0]!.url).toBe('wss://ws.rowboat.test/openai/live');
        expect(g.sockets[0]!.protocols).toEqual(['bearer', 'jwt']);
        expect(JSON.parse(g.sockets[0]!.sent[0]!)).toEqual({ type: 'start', sdp: 'offer', instructions: 'Be brief.', voice: 'halo', history: [{ role: 'user', text: 'Hi' }] });
    });

    it('offers only the nine built-in voices, and sends the agent’s own for a voice only the local key has', async () => {
        await writeConfig({ apiKey: 'sk-test', voices: { Atlas: 'voice_mine' } });
        h.signedIn = true;
        h.liveVoice = true;
        const { voices, defaults } = await live.liveVoices([atlas]);
        expect(voices.map((v) => v.id)).toEqual([...live.AGENT_VOICES]);
        expect(live.AGENT_VOICES).toContain(defaults.A1);
        const out = await live.startLiveSession({ sdp: 'offer', instructions: '', agent: atlas, voice: 'voice_mine' });
        expect(out.voice).toBe(defaults.A1);
    });

    it('falls back to the local key when the gateway can’t start the call, and says so when there is none', async () => {
        h.signedIn = true;
        h.liveVoice = true;
        g.refuse = true;
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow(/out of Rowboat credits/);
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ session: { id: 'live_own' }, transport: { type: 'webrtc', sdp: 'answer' } }), { status: 201 });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect((await live.startLiveSession({ sdp: 'offer', instructions: '' })).via).toBe('local');
    });

    it('tells listeners when the gateway is ending a call, and why', async () => {
        h.signedIn = true;
        h.liveVoice = true;
        const ends: unknown[] = [];
        const off = live.onLiveGatewayEnd((e) => ends.push(e));
        await live.startLiveSession({ sdp: 'offer', instructions: '' });
        g.sockets[0]!.say({ type: 'closing', reason: 'credits' });
        g.sockets[0]!.say({ type: 'closed', reason: 'credits' });
        off();
        expect(ends).toEqual([{ sessionId: 'live_gw', reason: 'credits', final: false }, { sessionId: 'live_gw', reason: 'credits', final: true }]);
    });

    // The socket opens on Start, so the gateway's checks run while the window makes its offer (2026-12-05).
    it('starts the call on the socket opened when Start was pressed, and only the first call', async () => {
        h.signedIn = true;
        h.liveVoice = true;
        await live.prepareLiveSession();
        expect(g.sockets).toHaveLength(1);
        await new Promise((r) => setTimeout(r, 5));
        expect(g.sockets[0]!.sent).toEqual([]);
        const ends: unknown[] = [];
        const off = live.onLiveGatewayEnd((e) => ends.push(e));
        const out = await live.startLiveSession({ sdp: 'offer', instructions: 'Be brief.' });
        expect(out.sessionId).toBe('live_gw');
        expect(g.sockets).toHaveLength(1);
        expect(JSON.parse(g.sockets[0]!.sent[0]!)).toMatchObject({ type: 'start', sdp: 'offer' });
        g.sockets[0]!.say({ type: 'closed', reason: 'credits' });
        expect(ends).toEqual([{ sessionId: 'live_gw', reason: 'credits', final: true }]);
        off();
        // A reconnect opens its own.
        await live.startLiveSession({ sdp: 'offer', instructions: '' });
        expect(g.sockets).toHaveLength(2);
    });

    it('lets go of a prepared socket that is not used, having started nothing', async () => {
        vi.useFakeTimers();
        try {
            h.signedIn = true;
            h.liveVoice = true;
            await live.prepareLiveSession();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(g.sockets[0]!.closed).toBe(true);
            expect(g.sockets[0]!.sent).toEqual([]);
            await live.prepareLiveSession();
            live.endAllLiveSessions();
            await vi.advanceTimersByTimeAsync(0);
            expect(g.sockets[1]!.closed).toBe(true);
            expect(g.sockets[1]!.sent).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('opens nothing when the gateway doesn’t run calls', async () => {
        await live.prepareLiveSession();
        expect(g.sockets).toHaveLength(0);
    });

    // The gateway holds no connection to a call, so it must hear every hang-up (2026-12-02).
    it('hangs up by closing the gateway’s socket, one call or every call when the window closes', async () => {
        h.signedIn = true;
        h.liveVoice = true;
        const ends: unknown[] = [];
        const off = live.onLiveGatewayEnd((e) => ends.push(e));
        await live.startLiveSession({ sdp: 'offer', instructions: '' });
        live.endLiveSession('someone_else');
        expect(g.sockets[0]!.closed).toBe(false);
        live.endLiveSession('live_gw');
        expect(g.sockets[0]!.closed).toBe(true);
        await live.startLiveSession({ sdp: 'offer', instructions: '' });
        live.endAllLiveSessions();
        expect(g.sockets[1]!.closed).toBe(true);
        off();
        // Hanging up is not the gateway ending a call: nothing to tell.
        expect(ends).toEqual([]);
    });
});
