import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HuddleListener, listenUrl, pcmFromBase64 } from './listener';

// A group huddle's ears on the phone (2026-12-22, #1798): Deepgram over Rowboat's proxy, Flux first and
// Nova when the server has no Flux, a dropped socket reconnected with what was being said kept.

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
  sent: unknown[] = [];
  closed = false;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code?: number }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string, readonly protocols: string[]) {
    FakeSocket.all.push(this);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  say(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
}

const turn = (event: string, index: number, transcript: string) => ({ type: 'TurnInfo', event, turn_index: index, transcript, audio_window_end: 1 });

function listen() {
  const heard = { interim: [] as string[], utterances: [] as string[], connected: [] as boolean[] };
  const listener = new HuddleListener({
    websocketApiUrl: 'wss://api.example.com/',
    getToken: async () => 'tok',
    keyterms: ['Atlas'],
    socket: (url, protocols) => new FakeSocket(url, protocols),
    handlers: {
      onInterim: (t) => heard.interim.push(t),
      onUtterance: (t) => heard.utterances.push(t),
      onConnected: (on) => heard.connected.push(on),
    },
  });
  return { listener, heard };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  FakeSocket.all = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('listenUrl', () => {
  it('is Rowboat’s Deepgram proxy, Flux on v2 with the names to spell', () => {
    const url = listenUrl('wss://api.example.com/', 'flux', ['Atlas', 'Nova']);
    expect(url.startsWith('wss://api.example.com/deepgram/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=16000')).toBe(true);
    expect(url).toContain('keyterm=Atlas&keyterm=Nova');
    expect(listenUrl('wss://api.example.com', 'nova', [])).toContain('/deepgram/v1/listen?model=nova-3');
  });
});

describe('HuddleListener', () => {
  it('signs in with the bearer token, sends the mic once open, and reads turns', async () => {
    const { listener, heard } = listen();
    listener.start();
    await settle();
    const ws = FakeSocket.all[0]!;
    expect(ws.protocols).toEqual(['bearer', 'tok']);
    expect(ws.binaryType).toBe('arraybuffer');
    ws.open();
    expect(heard.connected).toEqual([true]);
    const chunk = pcmFromBase64('AAEC');
    listener.audio(chunk);
    expect(ws.sent).toEqual([chunk]);
    ws.say(turn('StartOfTurn', 0, 'What about'));
    ws.say(turn('EndOfTurn', 0, 'What about the login fix?'));
    expect(heard.interim).toEqual(['What about']);
    expect(heard.utterances).toEqual(['What about the login fix?']);
    listener.stop();
    expect(ws.closed).toBe(true);
  });

  it('falls back to Nova when Flux never opens', async () => {
    const { listener } = listen();
    listener.start();
    await settle();
    FakeSocket.all[0]!.drop();
    await settle();
    expect(FakeSocket.all[1]!.url).toContain('/deepgram/v1/listen?model=nova-3');
    expect(listener.engineName).toBe('nova');
    listener.stop();
  });

  it('keeps what was being said across a dropped socket, and finishes it if nothing more comes', async () => {
    vi.useFakeTimers();
    const { listener, heard } = listen();
    listener.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeSocket.all[0]!;
    first.open();
    first.say(turn('Update', 0, 'Can you start'));
    // Words while the socket is down are kept for the next one.
    first.drop();
    const chunk = pcmFromBase64('AAEC');
    listener.audio(chunk);
    await vi.advanceTimersByTimeAsync(1000);
    const second = FakeSocket.all[1]!;
    second.open();
    expect(second.sent).toEqual([chunk]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(heard.utterances).toEqual(['Can you start']);
    listener.stop();
  });

  it('drops a half-heard turn when muted, and tells Flux the turn is over', async () => {
    const { listener, heard } = listen();
    listener.start();
    await settle();
    const ws = FakeSocket.all[0]!;
    ws.open();
    ws.say(turn('Update', 0, 'private thought'));
    listener.setMuted(true);
    expect(ws.sent).toEqual([JSON.stringify({ type: 'ForceEndTurn' })]);
    ws.say(turn('EndOfTurn', 0, 'private thought'));
    expect(heard.utterances).toEqual([]);
    listener.stop();
  });
});
