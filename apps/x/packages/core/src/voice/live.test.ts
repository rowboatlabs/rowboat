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

    it('is on with a key, on GPT-Live 1.1 and the default voice unless named', async () => {
        await writeConfig({ apiKey: 'sk-test' });
        expect(await live.liveAvailability()).toEqual({ available: true, model: 'gpt-live-1.1', voice: 'marin' });
        await writeConfig({ apiKey: 'sk-test', voice: 'meridian' });
        expect(await live.liveAvailability()).toMatchObject({ voice: 'meridian' });
    });
});

describe('startLiveSession', () => {
    it('posts the offer with the key and our own delegation, and returns the answer', async () => {
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer' } }), { status: 201 });
        const out = await live.startLiveSession({ sdp: 'offer', instructions: 'Be brief.' });
        expect(out).toEqual({ sessionId: 'live_1', sdp: 'answer', model: 'gpt-live-1.1', voice: 'marin' });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.url).toBe('https://api.openai.com/v1/live/sessions');
        expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
        expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
            session: { model: 'gpt-live-1.1', instructions: 'Be brief.', audio: { output: { voice: 'marin' } }, delegation: { type: 'client' } },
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

    it("says what OpenAI said when it refuses, and never calls out without a key", async () => {
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow(/needs an OpenAI key/);
        expect(calls).toHaveLength(0);
        await writeConfig({ apiKey: 'sk-test' });
        reply = () => new Response(JSON.stringify({ error: { message: 'No access to gpt-live-1.1' } }), { status: 403 });
        await expect(live.startLiveSession({ sdp: 'offer', instructions: '' })).rejects.toThrow('GPT-Live couldn’t start the call (403): No access to gpt-live-1.1');
    });
});
