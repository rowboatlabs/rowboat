import fs from 'node:fs/promises';
import path from 'node:path';
import { LIVE_MODEL } from '@x/spaces-client/dist/huddle-live.js';
import { WorkDir } from '../config/config.js';

// Huddles on GPT-Live (2026-12-02, exp/huddles-gpt-live, docs/huddles.md): the
// main process starts the call, so the OpenAI key never reaches a window. The
// window makes a WebRTC offer; this posts it to OpenAI with the call's setup
// and hands back the answer. Audio then goes straight between the window and
// OpenAI. The key is the person's own, in config/openai-live.json, until
// Rowboat's gateway has a route for this.

const LIVE_URL = 'https://api.openai.com/v1/live/sessions';
const CONFIG_FILE = 'openai-live.json';
// OpenAI's default voice; config/openai-live.json can name another.
const DEFAULT_VOICE = 'marin';
// OpenAI refuses bigger offers; ours are a few kilobytes.
const MAX_SDP = 64 * 1024;

type LiveConfig = { apiKey: string; voice: string; model: string };

async function readLiveConfig(): Promise<LiveConfig | null> {
    try {
        const raw = JSON.parse(await fs.readFile(path.join(WorkDir, 'config', CONFIG_FILE), 'utf8')) as Record<string, unknown>;
        const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
        if (!apiKey || apiKey.includes('PASTE_YOUR')) return null;
        const voice = typeof raw.voice === 'string' && raw.voice.trim() ? raw.voice.trim() : DEFAULT_VOICE;
        const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : LIVE_MODEL;
        return { apiKey, voice, model };
    } catch {
        return null;
    }
}

/** Whether a huddle can run on GPT-Live here, and on which model and voice. */
export async function liveAvailability(): Promise<{ available: boolean; model?: string; voice?: string }> {
    const config = await readLiveConfig();
    return config ? { available: true, model: config.model, voice: config.voice } : { available: false };
}

type HistoryItem = { role: 'user' | 'assistant' | 'developer'; text: string };

/** The conversation so far as GPT-Live takes it at the start of a call: one text part per message. */
const asInput = (history: readonly HistoryItem[]) => history.map((item) => ({
    type: 'message',
    role: item.role,
    content: [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.text }],
}));

/** Starts a GPT-Live call for the window's offer; the answer goes back to it. `history`: a dropped call's conversation, started again. */
export async function startLiveSession(input: { sdp: string; instructions: string; history?: readonly HistoryItem[] }): Promise<{ sessionId: string; sdp: string; model: string; voice: string }> {
    const config = await readLiveConfig();
    if (!config) throw new Error(`GPT-Live needs an OpenAI key in ${path.join(WorkDir, 'config', CONFIG_FILE)}`);
    if (!input.sdp.trim() || input.sdp.length > MAX_SDP) throw new Error('The call’s connection offer was not usable');
    const response = await fetch(LIVE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            session: {
                model: config.model,
                instructions: input.instructions,
                audio: { output: { voice: config.voice } },
                ...(input.history && input.history.length > 0 ? { input: asInput(input.history) } : {}),
                // Our app does the work it hands over (huddle-tools.ts), on our own models.
                delegation: { type: 'client' },
            },
            transport: { type: 'webrtc', sdp: input.sdp },
        }),
    });
    const body = await response.json().catch(() => null) as { session?: { id?: string }; transport?: { sdp?: string }; error?: { message?: string } } | null;
    if (!response.ok) throw new Error(`GPT-Live couldn’t start the call (${response.status}): ${body?.error?.message ?? response.statusText}`);
    const sessionId = body?.session?.id;
    const sdp = body?.transport?.sdp;
    if (!sessionId || !sdp) throw new Error('GPT-Live started the call but sent no answer');
    return { sessionId, sdp, model: config.model, voice: config.voice };
}
