import { sttParams, sttReader, type SttEngine, type SttReader } from '@x/spaces-client/dist/huddle-stt.js';

import type { TokenGetter } from './rowboat-api';

// A group huddle's ears on the phone (2026-12-22, #1798): the desktop's use-huddle-listener.ts. The mic
// is open the whole call and the speech-to-text (Deepgram Flux over Rowboat's proxy, Nova when the
// server has no Flux) says when a turn ends; what it asks for and how it is read are spaces-client's
// huddle-stt.ts, the same as the desktop's. The mic keeps streaming while an agent speaks so the
// person can cut in; the voice processing in HuddleVoice.swift keeps the agents' voices out of it.

// About ten seconds of words said while a lost socket reconnects.
const MAX_PENDING = 100;
// After reconnecting, this long without a word ends a turn the last socket was lost in.
const LOST_TURN_MS = 2000;

export type ListenerHandlers = {
  /** Words of the turn so far, as they arrive. */
  onInterim: (text: string) => void;
  /** A finished turn. */
  onUtterance: (text: string) => void;
  /** The socket is up (true) or reconnecting (false). */
  onConnected: (connected: boolean) => void;
};

type Socket = {
  readyState: number;
  binaryType: string;
  send(data: string | ArrayBuffer): void;
  close(): void;
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null;
  onerror: ((e: unknown) => void) | null;
};
export type SocketMaker = (url: string, protocols: string[]) => Socket;

const OPEN = 1;

/** Where the speech-to-text listens: Rowboat's Deepgram proxy, as the desktop's buildDeepgramListenUrl. */
export function listenUrl(websocketApiUrl: string, engine: SttEngine, keyterms: readonly string[]): string {
  return `${websocketApiUrl.replace(/\/+$/, '')}/deepgram/${engine === 'flux' ? 'v2' : 'v1'}/listen?${sttParams(engine, keyterms).toString()}`;
}

export function pcmFromBase64(audio: string): ArrayBuffer {
  const raw = atob(audio);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

export class HuddleListener {
  private engine: SttEngine = 'flux';
  private ws: Socket | null = null;
  private reader: SttReader | null = null;
  private active = false;
  private opened = false;
  private muted = false;
  private pending: ArrayBuffer[] = [];
  // Words of a turn the socket was lost in the middle of.
  private carry = '';
  private lostTurn: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly opts: { websocketApiUrl: string; getToken: TokenGetter; keyterms: readonly string[]; handlers: ListenerHandlers; socket?: SocketMaker },
  ) {}

  start(): void {
    if (this.active) return;
    this.active = true;
    void this.connect();
  }

  stop(): void {
    this.active = false;
    if (this.lostTurn) clearTimeout(this.lostTurn);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
    this.pending = [];
    this.carry = '';
  }

  /** A tenth of a second of the mic, as HuddleVoice sends it. */
  audio(chunk: ArrayBuffer): void {
    if (!this.active) return;
    const ws = this.ws;
    if (ws?.readyState === OPEN) ws.send(chunk);
    else if (this.opened && !this.muted) {
      // Reconnecting: their words are kept for the next socket.
      this.pending.push(chunk);
      if (this.pending.length > MAX_PENDING) this.pending.shift();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    // Muting drops what was half-heard, so it never ends up a turn.
    if (!muted) return;
    this.carry = '';
    this.reader?.drop();
    // Flux would otherwise wait out the turn it was in the middle of.
    if (this.engine === 'flux' && this.ws?.readyState === OPEN) this.ws.send(JSON.stringify({ type: 'ForceEndTurn' }));
  }

  get engineName(): SttEngine {
    return this.engine;
  }

  private async connect(): Promise<void> {
    if (!this.active) return;
    const engine = this.engine;
    let token: string;
    try {
      token = await this.opts.getToken();
    } catch {
      if (this.active) setTimeout(() => void this.connect(), 1000);
      return;
    }
    if (!this.active || this.ws) return;
    const make = this.opts.socket ?? ((url, protocols) => new WebSocket(url, protocols) as unknown as Socket);
    const ws = make(listenUrl(this.opts.websocketApiUrl, engine, this.opts.keyterms), ['bearer', token]);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const reader = sttReader(engine);
    this.reader = reader;
    const startedAt = Date.now();
    const current = () => this.ws === ws;
    ws.onopen = () => {
      if (!current()) return ws.close();
      this.opened = true;
      this.opts.handlers.onConnected(true);
      for (const chunk of this.pending.splice(0)) ws.send(chunk);
      // A turn the last socket was lost in: if they were done, nothing more comes to finish it.
      if (this.lostTurn) clearTimeout(this.lostTurn);
      this.lostTurn = setTimeout(() => {
        const lost = this.carry;
        this.carry = '';
        if (lost && this.active) this.opts.handlers.onUtterance(lost);
      }, LOST_TURN_MS);
    };
    ws.onmessage = (event) => {
      if (!current() || typeof event.data !== 'string') return;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      // Deepgram's own words for why it is about to hang up; never what was said.
      if (message.type === 'Error') console.warn('[huddle] speech-to-text error:', message.code, message.description);
      const read = reader.read(message);
      if (!read) return;
      const withCarry = (text: string) => (this.carry ? `${this.carry} ${text}` : text);
      // Still talking: their own turn will end.
      if ((read.interim || read.utterance) && this.lostTurn) clearTimeout(this.lostTurn);
      if (read.interim) this.opts.handlers.onInterim(withCarry(read.interim));
      if (read.utterance) {
        const text = withCarry(read.utterance);
        this.carry = '';
        this.opts.handlers.onUtterance(text);
      }
    };
    ws.onerror = () => {};
    ws.onclose = (event) => {
      if (!current()) return;
      this.ws = null;
      this.opts.handlers.onConnected(false);
      if (this.active) console.warn(`[huddle] speech-to-text: ${engine} closed after ${Math.round((Date.now() - startedAt) / 1000)}s, code ${event?.code ?? '–'}`);
      const lost = reader.take();
      if (lost) this.carry = this.carry ? `${this.carry} ${lost}` : lost;
      if (!this.active) return;
      // Never opened in this call: a server without the Flux route.
      if (!this.opened && engine === 'flux') {
        console.info('[huddle] Flux isn’t available; using Nova');
        this.engine = 'nova';
        void this.connect();
        return;
      }
      // A huddle is long-lived: reconnect rather than go deaf mid-call. At once after a call that was
      // working; a second apart when it keeps failing.
      const wait = Date.now() - startedAt > 5000 ? 0 : 1000;
      setTimeout(() => {
        if (this.active && !this.ws) void this.connect();
      }, wait);
    };
  }
}

