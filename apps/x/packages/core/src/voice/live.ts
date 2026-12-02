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
// OpenAI refuses bigger offers; ours are a few kilobytes.
const MAX_SDP = 64 * 1024;

// A voice per agent (2026-12-02, GPT-Live phase 2): the classic call has one
// voice for every agent; on GPT-Live each agent gets one of OpenAI's English
// voices, picked from its id so it is always the same one. OpenAI's default
// voice first. config/openai-live.json can set one voice for all ("voice"),
// or one per agent by id or name ("voices"); a "voice_…" id there is a voice
// made with OpenAI's prompt-to-voice.
export const AGENT_VOICES = ['marin', 'meridian', 'gleam', 'halo', 'vesper', 'willow', 'stone', 'pearl', 'ripple'] as const;

// How each sounds, for the picker on the huddle's start screen (2026-12-02), from OpenAI's voice list.
const VOICE_NOTES: Record<(typeof AGENT_VOICES)[number], string> = {
    marin: 'North American', meridian: 'North American, masculine', gleam: 'North American, feminine',
    halo: 'British, feminine', vesper: 'British, masculine', willow: 'Irish, feminine', stone: 'Irish, masculine',
    pearl: 'Australian, feminine', ripple: 'Australian, masculine',
};
const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

type LiveConfig = { apiKey: string; model: string; voice?: string; voices: Record<string, string> };
type LiveVoice = string | { id: string };

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The voice an agent speaks with: the config's, else its own from the list. */
export function voiceFor(config: Pick<LiveConfig, 'voice' | 'voices'>, agent?: { id: string; name: string }): LiveVoice {
    const named = (agent && (config.voices[agent.id] ?? config.voices[agent.name])) ?? config.voice;
    if (named) return named.startsWith('voice_') ? { id: named } : named;
    if (!agent) return AGENT_VOICES[0];
    let hash = 0;
    for (const ch of agent.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return AGENT_VOICES[hash % AGENT_VOICES.length]!;
}

async function readLiveConfig(): Promise<LiveConfig | null> {
    try {
        const raw = JSON.parse(await fs.readFile(path.join(WorkDir, 'config', CONFIG_FILE), 'utf8')) as Record<string, unknown>;
        const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
        if (!apiKey || apiKey.includes('PASTE_YOUR')) return null;
        const voices = raw.voices && typeof raw.voices === 'object'
            ? Object.fromEntries(Object.entries(raw.voices as Record<string, unknown>).flatMap(([k, v]) => (text(v) ? [[k, text(v)!]] : [])))
            : {};
        const voice = text(raw.voice);
        return { apiKey, model: text(raw.model) ?? LIVE_MODEL, voices, ...(voice ? { voice } : {}) };
    } catch {
        return null;
    }
}

/** Whether a huddle can run on GPT-Live here, and on which model; `voice` only when one is set for every agent. */
export async function liveAvailability(): Promise<{ available: boolean; model?: string; voice?: string }> {
    const config = await readLiveConfig();
    if (!config) return { available: false };
    return { available: true, model: config.model, ...(config.voice ? { voice: config.voice } : {}) };
}

export type LiveVoiceOption = { id: string; label: string; note: string };

/**
 * The voices to pick from before a GPT-Live huddle, and each agent's default
 * (2026-12-02, the user: "the voice picker should be available before starting
 * the call … it should have a default voice"): OpenAI's nine, then any made
 * with prompt-to-voice that openai-live.json names. The default is what the
 * agent would speak with unpicked: the config's, else its own from the list.
 */
export async function liveVoices(agents: ReadonlyArray<{ id: string; name: string }>): Promise<{ voices: LiveVoiceOption[]; defaults: Record<string, string> }> {
    const config = await readLiveConfig();
    if (!config) return { voices: [], defaults: {} };
    const voices: LiveVoiceOption[] = AGENT_VOICES.map((id) => ({ id, label: capital(id), note: VOICE_NOTES[id] }));
    const made = [...new Set([config.voice, ...Object.values(config.voices)].filter((v): v is string => !!v && v.startsWith('voice_')))];
    for (const id of made) voices.push({ id, label: 'Your voice', note: id });
    const named = (v: LiveVoice) => (typeof v === 'string' ? v : v.id);
    const defaults = Object.fromEntries(agents.map((a) => [a.id, named(voiceFor(config, a))]));
    return { voices, defaults };
}

/** A voice picked on the start screen, if it is one GPT-Live has or the config made; otherwise the agent's own. */
function pickedVoice(config: LiveConfig, picked: string | undefined): LiveVoice | null {
    if (!picked) return null;
    if ((AGENT_VOICES as readonly string[]).includes(picked)) return picked;
    const made = [config.voice, ...Object.values(config.voices)];
    return picked.startsWith('voice_') && made.includes(picked) ? { id: picked } : null;
}

type HistoryItem = { role: 'user' | 'assistant' | 'developer'; text: string };

/** The conversation so far as GPT-Live takes it at the start of a call: one text part per message. */
const asInput = (history: readonly HistoryItem[]) => history.map((item) => ({
    type: 'message',
    role: item.role,
    content: [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.text }],
}));

/** Starts a GPT-Live call for the window's offer; the answer goes back to it. `history`: a dropped call's conversation, started again. `voice`: the one picked before the call. */
export async function startLiveSession(input: { sdp: string; instructions: string; history?: readonly HistoryItem[]; agent?: { id: string; name: string }; voice?: string }): Promise<{ sessionId: string; sdp: string; model: string; voice: string }> {
    const config = await readLiveConfig();
    if (!config) throw new Error(`GPT-Live needs an OpenAI key in ${path.join(WorkDir, 'config', CONFIG_FILE)}`);
    if (!input.sdp.trim() || input.sdp.length > MAX_SDP) throw new Error('The call’s connection offer was not usable');
    // Picked before the call, and the same for the whole of it: a reconnect asks for it again.
    const voice = pickedVoice(config, input.voice) ?? voiceFor(config, input.agent);
    const response = await fetch(LIVE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            session: {
                model: config.model,
                instructions: input.instructions,
                audio: { output: { voice } },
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
    return { sessionId, sdp, model: config.model, voice: typeof voice === 'string' ? voice : voice.id };
}
