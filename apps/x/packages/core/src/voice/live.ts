import fs from 'node:fs/promises';
import path from 'node:path';
import { LIVE_MODEL } from '@x/spaces-client/dist/huddle-live.js';
import { LIVE_VOICES, VOICE_NOTES, agentVoice, gatewayVoices, isBuiltInVoice, startGatewayCall, type GatewayCall, type GatewayEnd } from '@x/spaces-client/dist/huddle-live-gateway.js';
import { isSignedIn } from '../account/account.js';
import { getAccessToken } from '../auth/tokens.js';
import { WorkDir } from '../config/config.js';
import { getRemoteConfig } from '../config/remote-config.js';

// Huddles on GPT-Live (2026-12-02, exp/huddles-gpt-live, docs/huddles.md): the
// main process starts the call, so no key ever reaches a window. The window
// makes a WebRTC offer; this gets it an answer, and audio then goes straight
// between the window and OpenAI. Two ways to start a call:
//
// - Rowboat's gateway, when signed in and it serves GPT-Live (`liveVoice` in
//   GET /v1/config): its /openai/live starts the call on Rowboat's key and
//   bills the person's credits. Its socket stays open for the call: closing
//   it hangs up (endLiveSession), and the gateway says when it ends one itself.
// - The person's own OpenAI key, in config/openai-live.json: for developers,
//   and where the gateway doesn't serve it. Also the fallback when the
//   gateway can't start a call.

const LIVE_URL = 'https://api.openai.com/v1/live/sessions';
const CONFIG_FILE = 'openai-live.json';
// OpenAI refuses bigger offers; ours are a few kilobytes.
const MAX_SDP = 64 * 1024;

// A voice per agent (2026-12-02, GPT-Live phase 2): each agent gets one of
// OpenAI's English voices, picked from its id so it is always the same one
// (spaces-client's huddle-live-gateway.ts, shared with the web). With the
// person's own key, config/openai-live.json can set one voice for all
// ("voice"), or one per agent by id or name ("voices"); a "voice_…" id there
// is a voice made with OpenAI's prompt-to-voice. The gateway takes only the nine.
export const AGENT_VOICES = LIVE_VOICES;
const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

type LiveConfig = { apiKey: string; model: string; voice?: string; voices: Record<string, string> };
type LiveVoice = string | { id: string };

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The voice an agent speaks with: the config's, else its own from the list. */
export function voiceFor(config: Pick<LiveConfig, 'voice' | 'voices'>, agent?: { id: string; name: string }): LiveVoice {
    const named = (agent && (config.voices[agent.id] ?? config.voices[agent.name])) ?? config.voice;
    if (named) return named.startsWith('voice_') ? { id: named } : named;
    return agentVoice(agent?.id);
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

/** Rowboat's websocket service, when the person is signed in and it serves GPT-Live; else null. */
async function gateway(): Promise<string | null> {
    if (!(await isSignedIn().catch(() => false))) return null;
    const remote = await getRemoteConfig().catch(() => null);
    return remote?.liveVoice && remote.websocketApiUrl ? remote.websocketApiUrl : null;
}

/** Whether a huddle can run on GPT-Live here, how, and on which model; `voice` only when the local config sets one for every agent. */
export async function liveAvailability(): Promise<{ available: boolean; via?: 'rowboat' | 'local'; model?: string; voice?: string }> {
    if (await gateway()) return { available: true, via: 'rowboat', model: LIVE_MODEL };
    const config = await readLiveConfig();
    if (!config) return { available: false };
    return { available: true, via: 'local', model: config.model, ...(config.voice ? { voice: config.voice } : {}) };
}

export type LiveVoiceOption = { id: string; label: string; note: string };

/**
 * The voices to pick from before a GPT-Live huddle, and each agent's default
 * (2026-12-02, the user: "the voice picker should be available before starting
 * the call … it should have a default voice"). Through the gateway, OpenAI's
 * nine. With the local key, those and any made with prompt-to-voice that
 * openai-live.json names, and the config's defaults.
 */
export async function liveVoices(agents: ReadonlyArray<{ id: string; name: string }>): Promise<{ voices: LiveVoiceOption[]; defaults: Record<string, string> }> {
    if (await gateway()) return gatewayVoices(agents);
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
    if (isBuiltInVoice(picked)) return picked;
    const made = [config.voice, ...Object.values(config.voices)];
    return picked.startsWith('voice_') && made.includes(picked) ? { id: picked } : null;
}

type HistoryItem = { role: 'user' | 'assistant' | 'developer'; text: string };
type StartInput = { sdp: string; instructions: string; history?: readonly HistoryItem[]; agent?: { id: string; name: string }; voice?: string };
type Started = { sessionId: string; sdp: string; model: string; voice: string; via: 'rowboat' | 'local' };

/** The conversation so far as GPT-Live takes it at the start of a call: one text part per message. */
const asInput = (history: readonly HistoryItem[]) => history.map((item) => ({
    type: 'message',
    role: item.role,
    content: [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.text }],
}));

// Calls the gateway runs: their sockets stay open until the call ends.
const gatewayCalls = new Map<string, GatewayCall>();
type GatewayEndListener = (end: GatewayEnd & { sessionId: string }) => void;
const gatewayListeners = new Set<GatewayEndListener>();

/** Hears when the gateway ends, or is about to end, a call it runs: for the window to say why, or to start the call again when it is lost. */
export function onLiveGatewayEnd(listener: GatewayEndListener): () => void {
    gatewayListeners.add(listener);
    return () => { gatewayListeners.delete(listener); };
}

/** Hangs up a call the gateway runs: its socket closes, and the gateway ends the call at OpenAI and bills it. */
export function endLiveSession(sessionId: string): void {
    const call = gatewayCalls.get(sessionId);
    gatewayCalls.delete(sessionId);
    call?.close();
}

/** Hangs up every call the gateway runs: the huddle window closed, so none of them has anyone on it. */
export function endAllLiveSessions(): void {
    for (const sessionId of [...gatewayCalls.keys()]) endLiveSession(sessionId);
}

async function viaGateway(websocketApiUrl: string, input: StartInput): Promise<Started> {
    // The gateway takes only OpenAI's nine; a voice made with the person's own key is theirs alone.
    const voice = isBuiltInVoice(input.voice) ? input.voice : agentVoice(input.agent?.id);
    let sessionId = '';
    const call = await startGatewayCall({
        websocketApiUrl,
        token: await getAccessToken(),
        start: { sdp: input.sdp, instructions: input.instructions, voice, ...(input.history && input.history.length > 0 ? { history: [...input.history] } : {}) },
        onEnd: (end) => {
            if (end.final) gatewayCalls.delete(sessionId);
            for (const listener of gatewayListeners) listener({ ...end, sessionId });
        },
    });
    sessionId = call.sessionId;
    gatewayCalls.set(sessionId, call);
    return { sessionId, sdp: call.sdp, model: LIVE_MODEL, voice, via: 'rowboat' };
}

async function viaOwnKey(config: LiveConfig, input: StartInput): Promise<Started> {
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
    return { sessionId, sdp, model: config.model, voice: typeof voice === 'string' ? voice : voice.id, via: 'local' };
}

/**
 * Starts a GPT-Live call for the window's offer; the answer goes back to it.
 * `history`: a dropped call's conversation, started again. `voice`: the one
 * picked before the call. Through the gateway when it serves GPT-Live, else
 * on the local key, which also takes over when the gateway can't start one.
 */
export async function startLiveSession(input: StartInput): Promise<Started> {
    if (!input.sdp.trim() || input.sdp.length > MAX_SDP) throw new Error('The call’s connection offer was not usable');
    const websocketApiUrl = await gateway();
    if (websocketApiUrl) {
        try {
            return await viaGateway(websocketApiUrl, input);
        } catch (err) {
            const config = await readLiveConfig();
            if (!config) throw err;
            console.warn(`[huddle] Rowboat's voice service couldn't start the call (${err instanceof Error ? err.message : 'failed'}); using the local OpenAI key`);
            return viaOwnKey(config, input);
        }
    }
    const config = await readLiveConfig();
    if (!config) throw new Error(`GPT-Live needs a Rowboat sign-in, or an OpenAI key in ${path.join(WorkDir, 'config', CONFIG_FILE)}`);
    return viaOwnKey(config, input);
}
