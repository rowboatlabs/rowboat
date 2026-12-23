// GPT-Live through Rowboat's gateway (2026-12-02, exp/huddles-gpt-live,
// docs/huddles.md): the websocket service's /openai/live starts a call on
// Rowboat's OpenAI key and bills it to the person. This is its client, shared
// by the desktop's main process and the web app, both of which have a
// WebSocket. The socket stays open for the call: closing it is how the call
// is hung up (the gateway then ends it at OpenAI and bills it, so a call must
// never outlive its socket), and the gateway says on it when it ends the call
// itself, and why. The contract is rowboatx-backend's packages/websocket/README.md.

/** OpenAI's built-in voices: the only ones the gateway takes, and the ones each agent's default comes from. */
export const LIVE_VOICES = ['marin', 'meridian', 'gleam', 'halo', 'vesper', 'willow', 'stone', 'pearl', 'ripple'] as const;
export type BuiltInVoice = (typeof LIVE_VOICES)[number];

/** How each sounds, for the picker on the huddle's start screen, from OpenAI's voice list. */
export const VOICE_NOTES: Record<BuiltInVoice, string> = {
    marin: 'North American', meridian: 'North American, masculine', gleam: 'North American, feminine',
    halo: 'British, feminine', vesper: 'British, masculine', willow: 'Irish, feminine', stone: 'Irish, masculine',
    pearl: 'Australian, feminine', ripple: 'Australian, masculine',
};

export const isBuiltInVoice = (voice: string | undefined): voice is BuiltInVoice => !!voice && (LIVE_VOICES as readonly string[]).includes(voice);

/** The voice a huddle starts on, for every agent: Meridian, North American and masculine (2026-12-10, the user's choice; was Pearl since 2026-12-03). The picker still changes it. */
export const DEFAULT_VOICE: BuiltInVoice = 'meridian';

/** The voices to pick from on the start screen, with each agent's default, when the gateway runs the call. */
export function gatewayVoices(agents: ReadonlyArray<{ id: string }>): { voices: Array<{ id: string; label: string; note: string }>; defaults: Record<string, string> } {
    return {
        voices: LIVE_VOICES.map((id) => ({ id, label: id.charAt(0).toUpperCase() + id.slice(1), note: VOICE_NOTES[id] })),
        defaults: Object.fromEntries(agents.map((a) => [a.id, DEFAULT_VOICE])),
    };
}

export type GatewayStart = {
    sdp: string;
    instructions: string;
    voice?: BuiltInVoice;
    history?: Array<{ role: 'user' | 'assistant' | 'developer'; text: string }>;
};

/**
 * Why the gateway ended, or is ending, a call. `final`: the call is over; otherwise it is about to be.
 * `restart`: the gateway is shutting down (a deploy), so start the call again; `connection_lost`: its
 * socket went without a word, so the call is no longer metered or ended from there: start it again too.
 */
export type GatewayEnd = { reason: 'credits' | 'time_limit' | 'restart' | 'connection_lost'; final: boolean };

const isReason = (r: unknown): r is Exclude<GatewayEnd['reason'], 'connection_lost'> => r === 'credits' || r === 'time_limit' || r === 'restart';

export type GatewayCall = {
    sessionId: string;
    sdp: string;
    close: () => void;
    /** Asks yes/no questions of a decision model (2026-12-23); null when it can't say in time. Absent on a gateway that has none. */
    decide?: (decision: { input: string; questions: string[] }) => Promise<Array<number | null> | null>;
};

type WebSocketLike = {
    readonly readyState: number;
    send(data: string): void;
    close(code?: number): void;
    addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown }) => void): void;
};
type WebSocketCtor = new (url: string, protocols?: string | string[]) => WebSocketLike;

// The gateway answers once the call is up and it has attached to it.
const ANSWER_MS = 30_000;
// The gateway gives OpenAI 1.5 s for a decision; past this nobody is waiting for it.
const DECIDE_MS = 2_000;

/**
 * The person's words for a gateway error code, or for a socket that wouldn't open. Always the app's
 * own: nothing on screen names the voice's model (2026-12-02), so the gateway's text isn't shown.
 */
export function gatewayErrorText(code: string | undefined): string {
    if (code === 'busy') return 'Voice is busy right now; try again in a minute.';
    if (code) return 'The huddle’s voice couldn’t start. Try again in a minute.';
    return 'Couldn’t reach Rowboat’s voice service. If you’re out of Rowboat credits, add some and try again.';
}

/**
 * Starts a call through the gateway and resolves with its WebRTC answer. `onEnd`
 * hears when the gateway ends the call or loses it; a socket that closes
 * without saying why counts as lost, since the call can no longer be metered.
 * `start` may still be on its way (2026-12-05, fix/huddle-connect-latency): the
 * socket opens now, so the gateway's sign-in and billing checks run while the
 * window makes its offer, and the start goes once both are ready. One that
 * fails closes the socket before anything was started.
 */
export function startGatewayCall(input: {
    websocketApiUrl: string;
    token: string;
    start: GatewayStart | Promise<GatewayStart>;
    onEnd: (end: GatewayEnd) => void;
    WebSocketImpl?: WebSocketCtor;
}): Promise<GatewayCall> {
    const Impl = input.WebSocketImpl ?? (globalThis as unknown as { WebSocket: WebSocketCtor }).WebSocket;
    const url = new URL('/openai/live', input.websocketApiUrl);
    url.protocol = url.protocol === 'http:' ? 'ws:' : url.protocol === 'https:' ? 'wss:' : url.protocol;
    const ws = new Impl(url.toString(), ['bearer', input.token]);
    return new Promise<GatewayCall>((resolve, reject) => {
        let answered = false;
        let ended = false;
        const deciding = new Map<string, (scores: Array<number | null> | null) => void>();
        let asked = 0;
        const decide: NonNullable<GatewayCall['decide']> = ({ input: text, questions }) => new Promise((done) => {
            if (ended) return done(null);
            const id = `d${++asked}`;
            const give = (scores: Array<number | null> | null) => {
                clearTimeout(late);
                deciding.delete(id);
                done(scores);
            };
            const late = setTimeout(() => give(null), DECIDE_MS);
            deciding.set(id, give);
            ws.send(JSON.stringify({ type: 'decide', id, input: text, questions }));
        });
        const end = (e: GatewayEnd) => {
            if (ended || !answered) return;
            if (e.final) ended = true;
            input.onEnd(e);
        };
        const timer = setTimeout(() => fail(new Error('Rowboat’s voice service didn’t answer in time.')), ANSWER_MS);
        const fail = (err: Error) => {
            if (answered) return;
            answered = true;
            ended = true;
            clearTimeout(timer);
            try { ws.close(); } catch { /* already closed */ }
            reject(err);
        };
        const opened = new Promise<void>((resolve) => ws.addEventListener('open', () => resolve()));
        Promise.all([input.start, opened]).then(
            ([start]) => { if (!answered) ws.send(JSON.stringify({ type: 'start', ...start })); },
            (err: unknown) => fail(err instanceof Error ? err : new Error(String(err))),
        );
        ws.addEventListener('message', (event) => {
            let message: { type?: string; sessionId?: string; sdp?: string; code?: string; message?: string; reason?: string; id?: string; scores?: Array<number | null> | null; decisions?: boolean };
            try {
                message = JSON.parse(String(event.data));
            } catch {
                return;
            }
            if (message.type === 'answer' && message.sessionId && message.sdp && !answered) {
                answered = true;
                clearTimeout(timer);
                resolve({ sessionId: message.sessionId, sdp: message.sdp, close: () => { ended = true; ws.close(1000); }, ...(message.decisions ? { decide } : {}) });
            } else if (message.type === 'decision' && message.id) {
                deciding.get(message.id)?.(Array.isArray(message.scores) ? message.scores : null);
            } else if (message.type === 'error') {
                fail(new Error(gatewayErrorText(message.code)));
            } else if (message.type === 'closing' && isReason(message.reason)) {
                end({ reason: message.reason, final: false });
            } else if (message.type === 'closed') {
                end({ reason: isReason(message.reason) ? message.reason : 'connection_lost', final: true });
            }
        });
        ws.addEventListener('close', () => {
            if (!answered) fail(new Error(gatewayErrorText(undefined)));
            else end({ reason: 'connection_lost', final: true });
        });
        ws.addEventListener('error', () => {
            if (!answered) fail(new Error(gatewayErrorText(undefined)));
        });
    });
}
