import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Huddles on GPT-Live (2026-12-02): the key is read in the main process and
// the call is started there; the window only sees the connection answer.

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('../config/config.js', () => ({ get WorkDir() { return h.dir; } }));

let live: typeof import('./live.js');
let calls: Array<{ url: string; init: RequestInit }> = [];
let reply: () => Response = () => new Response('{}');

const writeConfig = (config: unknown) => fs.writeFile(path.join(h.dir, 'config', 'openai-live.json'), JSON.stringify(config));

beforeEach(async () => {
    h.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'huddle-live-'));
    await fs.mkdir(path.join(h.dir, 'config'));
    calls = [];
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
        expect(await live.liveAvailability()).toEqual({ available: true, model: 'gpt-live-1.1' });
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
    it('gives each agent its own voice from the list, always the same one', () => {
        const voices = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].map((id) => live.voiceFor({ voices: {} }, { id, name: id }));
        for (const v of voices) expect(live.AGENT_VOICES).toContain(v);
        expect(new Set(voices).size).toBeGreaterThan(1);
        expect(live.voiceFor({ voices: {} }, atlas)).toBe(live.voiceFor({ voices: {} }, atlas));
        expect(live.voiceFor({ voices: {} })).toBe('marin');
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
        expect(out).toEqual({ sessionId: 'live_1', sdp: 'answer', model: 'gpt-live-1.1', voice });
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
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow(/needs an OpenAI key/);
        expect(calls).toHaveLength(0);
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ error: { message: 'No access to gpt-live-1.1' } }), { status: 403 });
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow('GPT-Live couldn’t start the call (403): No access to gpt-live-1.1');
    });
});
