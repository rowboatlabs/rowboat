import { RTCPeerConnection, mediaDevices, type MediaStream } from 'react-native-webrtc';
import { startGatewayCall, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';
import type { LiveHistoryItem } from '@x/spaces-client/dist/huddle-live.js';

import { configureHuddleAudio, setHuddleAudioEnabled } from '../../../modules/huddle-audio';

// One GPT-Live call from the phone (2026-12-12, docs/huddles.md "On the
// phone"): the desktop's lib/huddle-live-connection.ts on react-native-webrtc.
// The phone starts the call itself through Rowboat's gateway
// (spaces-client's huddle-live-gateway.ts, over React Native's WebSocket), as
// the web does; the token goes to the gateway, never to OpenAI. The socket
// stays open for the call: closing it is how the call is hung up.

/** A GPT-Live server event, as the data channel delivers it. */
export type LiveServerEvent = { type: string } & Record<string, unknown>;

/** How the gateway ended the call, or is about to: the shared client's reasons. */
export type GatewayEndReason = 'credits' | 'time_limit' | 'restart' | 'connection_lost';

// The desktop's: the offer waits at most a second for its network candidates.
const ICE_MS = 1_000;

type Channel = ReturnType<RTCPeerConnection['createDataChannel']>;

export type LiveHandlers = {
  onEvent: (event: LiveServerEvent) => void;
  /** The connection broke or its channel closed. */
  onLost: () => void;
  /** The gateway is ending the call, or has. */
  onGatewayEnd: (reason: GatewayEndReason, final: boolean) => void;
};

export type LiveConnection = {
  sessionId: string;
  /** Sends a client event; false when the channel isn't open. */
  send: (event: { type: string } & Record<string, unknown>) => boolean;
  /** The mic, to mute (a muted track sends silence); null on a call made ahead until it is taken. */
  readonly mic: MediaStream | null;
  /** Puts the mic on a call made ahead: its empty sender is filled, so no new offer is needed. */
  useMic: (mic: MediaStream) => Promise<void>;
  /** The mic's level and the agent's, 0 to 1, from WebRTC's own stats. */
  levels: () => Promise<{ mic: number; voice: number }>;
  connected: () => boolean;
  /** The connection broke, its channel closed, or the gateway ended it, before anyone listened. */
  readonly dead: boolean;
  /**
   * Hands the call over: the events that came while nobody listened (GPT-Live can say
   * session.started before the answer is set here, and a call made ahead is up long before
   * Start), then each as it comes. Until then they wait, so nothing told to the call in answer to
   * one is sent before the caller can send. A call made ahead was muted at GPT-Live; it is
   * unmuted first, before anything replayed can make it speak.
   */
  listen: (handlers: LiveHandlers) => void;
  /** Hangs up: asks GPT-Live to end it, closes the gateway's socket, and lets go of the mic. */
  close: () => void;
};

export type ConnectInput = {
  websocketApiUrl: string;
  token: string;
  instructions: string;
  voice: BuiltInVoice;
  history?: LiveHistoryItem[];
  /** The mic; absent, the call is made without it and muted at GPT-Live until it is taken. */
  mic?: MediaStream;
  /** Called as each step finishes, for the words under the orb. */
  mark?: (step: 'answer' | 'connected') => void;
  /** False once nobody wants this call any more: it is then hung up, and null comes back. */
  wanted: () => boolean;
};

export class MicDeniedError extends Error {
  constructor() {
    super('Allow the microphone to start a huddle');
  }
}

/** Gets the mic for a call; MicDeniedError when it isn't allowed. */
export async function getMic(): Promise<MediaStream> {
  // The call's audio session is set before WebRTC touches the mic, as it is before the peer.
  configureHuddleAudio();
  // iOS's voice processing does the echo cancelling, noise suppression and gain the desktop asks for.
  const mic = await mediaDevices.getUserMedia({ audio: true, video: false }).catch(() => null);
  if (!mic) throw new MicDeniedError();
  return mic;
}

/** Starts a GPT-Live call: offer, call started at the gateway, answer set. Null when it stopped being wanted. */
export async function connectLive(input: ConnectInput): Promise<LiveConnection | null> {
  const ahead = !input.mic;
  // Before the peer starts its audio: the speaker, with Bluetooth allowed (modules/huddle-audio).
  configureHuddleAudio();
  // A call made ahead keeps WebRTC's audio off, so the mic isn't opened (or its light lit) for a
  // call nobody is on yet; Start turns it on. Any other call has it on.
  setHuddleAudioEnabled(!ahead);

  const pc = new RTCPeerConnection({});
  let mic: MediaStream | null = input.mic ?? null;
  const track = mic?.getAudioTracks()[0];
  // The mic's sender, made with the call so a mic added later needs no new offer (replaceTrack).
  const transceiver = pc.addTransceiver(track ?? 'audio', { direction: 'sendrecv' });
  // The event channel is made before the offer, as GPT-Live expects.
  const dc: Channel = pc.createDataChannel('oai-events');

  let closed = false;
  let dead = false;
  let gatewayClose: (() => void) | null = null;
  const close = () => {
    if (closed) return;
    closed = true;
    if (dc.readyState === 'open') {
      try {
        dc.send(JSON.stringify({ type: 'session.close' }));
      } catch {
        /* closing anyway */
      }
    }
    dc.close();
    pc.close();
    mic?.getTracks().forEach((t) => t.stop());
    // Through the gateway a call is hung up by closing its socket (2026-12-02).
    gatewayClose?.();
  };

  let handlers: LiveHandlers | null = null;
  const waiting: LiveServerEvent[] = [];
  let mutedAhead = false;
  // Lost before anyone listened: a call made ahead is hung up then (the desktop's), and its taker
  // makes another; one being made the usual way is told once it is listened to.
  const lost = () => {
    if (closed) return;
    dead = true;
    if (handlers) handlers.onLost();
    else if (ahead) close();
  };
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'connected') input.mark?.('connected');
    if (pc.connectionState === 'failed') lost();
  });
  dc.addEventListener('message', (e) => {
    let event: LiveServerEvent;
    try {
      event = JSON.parse(String((e as { data?: unknown }).data)) as LiveServerEvent;
    } catch {
      return;
    }
    if (handlers) return handlers.onEvent(event);
    // GPT-Live ended a call made ahead before anyone took it (it expires a call with no mic after
    // ~30 s, sparta's real calls, 2026-12-07): hang up at the gateway now, or it bills by its own
    // clock, at the active rate, until the phone lets go.
    if (event.type === 'session.closed' && ahead) {
      dead = true;
      return close();
    }
    // Made ahead and up with nobody on it: GPT-Live bills a muted call at its standby rate.
    if (event.type === 'session.started' && ahead) {
      dc.send(JSON.stringify({ type: 'session.input_audio.mute' }));
      mutedAhead = true;
    }
    waiting.push(event);
  });
  dc.addEventListener('close', lost);

  try {
    const offer = await pc.createOffer({});
    await pc.setLocalDescription(offer);
    await iceGathered(pc);
    if (!input.wanted()) {
      close();
      return null;
    }
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new Error('No connection offer was made');
    const call = await startGatewayCall({
      websocketApiUrl: input.websocketApiUrl,
      token: input.token,
      start: { sdp, instructions: input.instructions, voice: input.voice, ...(input.history && input.history.length > 0 ? { history: input.history } : {}) },
      onEnd: (end) => {
        if (closed) return;
        if (handlers) return handlers.onGatewayEnd(end.reason, end.final);
        // Ended by the gateway before anyone took it: its taker makes another.
        dead = true;
        if (ahead) close();
      },
      WebSocketImpl: WebSocket as never,
    });
    gatewayClose = call.close;
    if (!input.wanted()) {
      close();
      return null;
    }
    input.mark?.('answer');
    console.info(`[huddle] GPT-Live call ${call.sessionId}, voice ${input.voice}${ahead ? ', made ahead' : ''}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: call.sdp });
    return {
      sessionId: call.sessionId,
      get mic() {
        return mic;
      },
      useMic: async (next) => {
        if (closed) {
          next.getTracks().forEach((t) => t.stop());
          return;
        }
        mic = next;
        await transceiver.sender.replaceTrack(next.getAudioTracks()[0] ?? null);
        setHuddleAudioEnabled(true);
      },
      send: (event) => {
        if (closed || dc.readyState !== 'open') return false;
        dc.send(JSON.stringify(event));
        return true;
      },
      levels: () => levelsOf(pc),
      connected: () => !closed && pc.connectionState === 'connected' && dc.readyState === 'open',
      get dead() {
        return dead || closed;
      },
      listen: (next) => {
        handlers = next;
        if (mutedAhead && dc.readyState === 'open') dc.send(JSON.stringify({ type: 'session.input_audio.unmute' }));
        for (const event of waiting.splice(0)) next.onEvent(event);
        if (dead && !closed) next.onLost();
      },
      close,
    };
  } catch (err) {
    close();
    throw err;
  }
}

// A call made while the start screen shows, for Start to take (2026-12-12, the desktop's
// prestartLive in lib/huddle-live-connection.ts, docs/huddles.md "Connecting (2026-12-07)"):
// connecting is ~3.5 s of round trips that can't overlap a tap. It has no mic until it is taken
// (an empty sender, filled with replaceTrack) and WebRTC's audio stays off, so nothing is heard and
// the mic light stays off, and it is muted at GPT-Live (standby, $0.02/min). GPT-Live expires a call
// with no mic after ~30 s (sparta's real calls, 2026-12-07), so one not taken within PRESTART_MS is
// hung up before that, and one GPT-Live ends first is hung up at the gateway at once (connectLive).
export const PRESTART_MS = 25_000;

/** Which call a start would ask for: one made ahead for anything else is not it. */
export const liveKey = (agentId: string, voice: string, instructions: string) => JSON.stringify([agentId, voice, instructions]);

type Slot = { key: string; call: Promise<LiveConnection | null>; drop: () => void };
let slot: Slot | null = null;

/** Makes the call ahead, unless one for the same key is already made or on its way; any other is hung up. */
export function prestartLive(key: string, input: Omit<ConnectInput, 'mic' | 'wanted' | 'mark' | 'token' | 'history'> & { getToken: () => Promise<string> }): void {
  if (slot?.key === key) return;
  dropPrestarted();
  let wanted = true;
  let made: LiveConnection | null = null;
  const { getToken, ...rest } = input;
  const call = getToken()
    .then((token) => (wanted ? connectLive({ ...rest, token, wanted: () => wanted }) : null))
    .then((c) => {
      // Dropped after its last check of `wanted`: hung up now.
      if (!wanted) {
        c?.close();
        return null;
      }
      return (made = c);
    })
    .catch((err: unknown) => {
      console.info(`[huddle] the call made ahead failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
  const timer = setTimeout(() => {
    if (slot === entry) dropPrestarted();
  }, PRESTART_MS);
  const entry: Slot = {
    key,
    call,
    drop: () => {
      clearTimeout(timer);
      wanted = false;
      made?.close();
    },
  };
  slot = entry;
}

/**
 * The call made ahead for this key, taken: it is the caller's from now on. Null when there is none,
 * it was for something else, or it broke; then a call is made the usual way.
 */
export function takePrestarted(key: string): Promise<LiveConnection | null> | null {
  if (!slot) return null;
  if (slot.key !== key) {
    dropPrestarted();
    return null;
  }
  const taken = slot;
  slot = null;
  return taken.call.then((c) => {
    if (c?.dead) {
      c.close();
      return null;
    }
    return c;
  });
}

/** Hangs up the call made ahead, if there is one. */
export function dropPrestarted(): void {
  const s = slot;
  slot = null;
  s?.drop();
}

/** The mic's and the agent's audio level, from the call's stats: React Native has no Web Audio to measure them with. */
async function levelsOf(pc: RTCPeerConnection): Promise<{ mic: number; voice: number }> {
  let mic = 0;
  let voice = 0;
  try {
    const stats = (await pc.getStats()) as Map<string, { type?: string; kind?: string; audioLevel?: number }>;
    stats.forEach((s) => {
      if (s.kind !== 'audio' || typeof s.audioLevel !== 'number') return;
      if (s.type === 'inbound-rtp') voice = Math.max(voice, s.audioLevel);
      else if (s.type === 'media-source') mic = Math.max(mic, s.audioLevel);
    });
  } catch {
    /* closed meanwhile */
  }
  return { mic, voice };
}

/** Waits for the offer's network candidates, up to ICE_MS; the offer then carries those found so far. */
function iceGathered(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    };
    const timer = setTimeout(done, ICE_MS);
    function onState() {
      if (pc.iceGatheringState === 'complete') done();
    }
    pc.addEventListener('icegatheringstatechange', onState);
  });
}
