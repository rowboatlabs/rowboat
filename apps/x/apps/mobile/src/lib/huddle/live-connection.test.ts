import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The call made while the start screen shows (2026-12-12, the desktop's prestartLive): no mic and
// WebRTC's audio off until Start takes it, muted at GPT-Live, hung up after 25 s, when another is
// wanted, or when GPT-Live or the gateway ends it first.

type Sent = Record<string, unknown>;
type Listener = (e: { data?: string }) => void;

class FakeChannel {
  readyState = 'open';
  sent: Sent[] = [];
  private listeners = new Map<string, Listener[]>();
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Sent);
  }
  close() {
    this.readyState = 'closed';
  }
  emit(event: Sent) {
    for (const fn of this.listeners.get('message') ?? []) fn({ data: JSON.stringify(event) });
  }
  drop() {
    for (const fn of this.listeners.get('close') ?? []) fn({});
  }
}

const h = vi.hoisted(() => ({
  peers: [] as Array<{ dc: { sent: Sent[]; emit: (e: Sent) => void; drop: () => void }; tracks: unknown[]; replaced: unknown[]; closed: boolean }>,
  audio: [] as boolean[],
  ended: [] as string[],
  onEnd: [] as Array<(end: { reason: string; final: boolean }) => void>,
  sessions: 0,
  hold: null as null | Promise<void>,
}));

vi.mock('react-native-webrtc', () => ({
  RTCPeerConnection: class {
    dc = new FakeChannel();
    tracks: unknown[] = [];
    replaced: unknown[] = [];
    closed = false;
    iceGatheringState = 'complete';
    connectionState = 'new';
    localDescription: { sdp: string } | null = null;
    constructor() {
      h.peers.push(this);
    }
    addTransceiver(track: unknown) {
      this.tracks.push(track);
      return { sender: { replaceTrack: async (t: unknown) => void this.replaced.push(t) } };
    }
    createDataChannel() {
      return this.dc;
    }
    async createOffer() {
      return { type: 'offer', sdp: 'offer-sdp' };
    }
    async setLocalDescription(d: { sdp: string }) {
      this.localDescription = d;
    }
    async setRemoteDescription() {}
    addEventListener() {}
    removeEventListener() {}
    close() {
      this.closed = true;
    }
  },
  mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => ['mic-track'], getTracks: () => [] }) },
}));
vi.mock('@x/spaces-client/dist/huddle-live-gateway.js', () => ({
  startGatewayCall: async (opts: { onEnd: (end: { reason: string; final: boolean }) => void }) => {
    if (h.hold) await h.hold;
    const sessionId = `sess_${++h.sessions}`;
    h.onEnd.push(opts.onEnd);
    return { sessionId, sdp: 'answer-sdp', close: () => void h.ended.push(sessionId) };
  },
}));
vi.mock('../../../modules/huddle-audio', () => ({
  configureHuddleAudio: () => {},
  setHuddleAudioEnabled: (on: boolean) => void h.audio.push(on),
}));

const { dropPrestarted, liveKey, prestartLive, PRESTART_MS, takePrestarted } = await import('./live-connection');

const input = { websocketApiUrl: 'wss://ws.test', getToken: async () => 'tok', instructions: 'Be Atlas.', voice: 'meridian' as const };
const key = liveKey('A1', 'meridian', 'Be Atlas.');
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const noop = () => {};

beforeEach(() => {
  h.peers.length = 0;
  h.audio.length = 0;
  h.ended.length = 0;
  h.onEnd.length = 0;
  h.sessions = 0;
  h.hold = null;
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  dropPrestarted();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('prestartLive', () => {
  it('makes the call with an empty sender and the audio off, mutes it once up, and Start fills the sender and unmutes before anything it says', async () => {
    prestartLive(key, input);
    await flush();
    const peer = h.peers[0]!;
    expect(peer.tracks).toEqual(['audio']);
    expect(h.audio).toEqual([false]);
    peer.dc.emit({ type: 'session.started' });
    expect(peer.dc.sent).toEqual([{ type: 'session.input_audio.mute' }]);

    const conn = (await takePrestarted(key))!;
    expect(conn.sessionId).toBe('sess_1');
    expect(conn.mic).toBeNull();
    const mic = { getAudioTracks: () => ['mic-track'], getTracks: () => [] } as never;
    await conn.useMic(mic);
    expect(peer.replaced).toEqual(['mic-track']);
    expect(h.audio).toEqual([false, true]);
    expect(conn.mic).toBe(mic);

    const seen: string[] = [];
    conn.listen({ onEvent: (e) => { seen.push(e.type); conn.send({ type: 'opener' }); }, onLost: noop, onGatewayEnd: noop });
    expect(seen).toEqual(['session.started']);
    expect(peer.dc.sent.map((e) => e.type)).toEqual(['session.input_audio.mute', 'session.input_audio.unmute', 'opener']);
    expect(h.ended).toEqual([]);
  });

  it('hangs up a call nobody took after 25 seconds', async () => {
    vi.useFakeTimers();
    prestartLive(key, input);
    await vi.advanceTimersByTimeAsync(0);
    const peer = h.peers[0]!;
    await vi.advanceTimersByTimeAsync(PRESTART_MS - 1);
    expect(h.ended).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(peer.dc.sent).toContainEqual({ type: 'session.close' });
    expect(peer.closed).toBe(true);
    expect(h.ended).toEqual(['sess_1']);
    expect(takePrestarted(key)).toBeNull();
  });

  it('hangs up at the gateway the moment GPT-Live ends a call nobody took', async () => {
    prestartLive(key, input);
    await flush();
    const peer = h.peers[0]!;
    peer.dc.emit({ type: 'session.started' });
    peer.dc.emit({ type: 'session.closed', reason: 'expired' });
    expect(h.ended).toEqual(['sess_1']);
    expect(peer.closed).toBe(true);
    expect(await takePrestarted(key)).toBeNull();
  });

  it('lets go of a call the gateway ended before anyone took it', async () => {
    prestartLive(key, input);
    await flush();
    h.onEnd[0]!({ reason: 'credits', final: true });
    expect(h.ended).toEqual(['sess_1']);
    expect(await takePrestarted(key)).toBeNull();
  });

  it('hangs up the one made for another agent or voice, and makes the new one', async () => {
    prestartLive(key, input);
    await flush();
    prestartLive(key, input);
    await flush();
    expect(h.peers).toHaveLength(1);
    prestartLive(liveKey('A1', 'halo', 'Be Atlas.'), { ...input, voice: 'halo' as const });
    await flush();
    expect(h.peers).toHaveLength(2);
    expect(h.ended).toEqual(['sess_1']);
    // Start asks for the first: it is gone, and so is the second, which wasn't asked for.
    expect(takePrestarted(key)).toBeNull();
    await flush();
    expect(h.ended).toEqual(['sess_1', 'sess_2']);
  });

  it('hangs up a call dropped while it was still being started, once it is', async () => {
    let answer = noop;
    h.hold = new Promise<void>((resolve) => {
      answer = resolve;
    });
    prestartLive(key, input);
    await flush();
    dropPrestarted();
    answer();
    await flush();
    expect(h.ended).toEqual(['sess_1']);
    expect(h.peers[0]!.closed).toBe(true);
  });

  it('hands Start a call still on its way, and the call then is Start’s', async () => {
    let answer = noop;
    h.hold = new Promise<void>((resolve) => {
      answer = resolve;
    });
    prestartLive(key, input);
    await flush();
    const taken = takePrestarted(key)!;
    answer();
    expect((await taken)?.sessionId).toBe('sess_1');
    dropPrestarted();
    expect(h.ended).toEqual([]);
  });

  it('never hands over a call whose connection broke while it waited', async () => {
    prestartLive(key, input);
    await flush();
    h.peers[0]!.dc.drop();
    expect(await takePrestarted(key)).toBeNull();
    expect(h.ended).toEqual(['sess_1']);
  });
});
