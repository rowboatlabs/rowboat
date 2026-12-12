import { RTCPeerConnection, mediaDevices, type MediaStream } from 'react-native-webrtc';
import { startGatewayCall, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';
import type { LiveHistoryItem } from '@x/spaces-client/dist/huddle-live.js';

import { configureHuddleAudio } from '../../../modules/huddle-audio';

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

export type LiveConnection = {
  sessionId: string;
  /** Sends a client event; false when the channel isn't open. */
  send: (event: { type: string } & Record<string, unknown>) => boolean;
  /** The mic, to mute: a muted track sends silence. */
  mic: MediaStream;
  /** The mic's level and the agent's, 0 to 1, from WebRTC's own stats. */
  levels: () => Promise<{ mic: number; voice: number }>;
  connected: () => boolean;
  /**
   * Hands over the events: those that came while the call was being set up (GPT-Live can say
   * session.started before the answer is set here), then each as it comes. Until then they wait,
   * so nothing told to the call in answer to one is sent before the caller can send.
   */
  listen: (onEvent: (event: LiveServerEvent) => void) => void;
  /** Hangs up: asks GPT-Live to end it, closes the gateway's socket, and lets go of the mic. */
  close: () => void;
};

export type ConnectInput = {
  websocketApiUrl: string;
  token: string;
  instructions: string;
  voice: BuiltInVoice;
  history?: LiveHistoryItem[];
  /** The connection broke or its channel closed. */
  onLost: () => void;
  /** The gateway is ending the call, or has. */
  onGatewayEnd: (reason: GatewayEndReason, final: boolean) => void;
  /** Called as each step finishes, for the words under the orb. */
  mark?: (step: 'mic' | 'answer' | 'connected') => void;
  /** False once nobody wants this call any more: it is then hung up, and null comes back. */
  wanted: () => boolean;
};

export class MicDeniedError extends Error {
  constructor() {
    super('Allow the microphone to start a huddle');
  }
}

/** Starts a GPT-Live call: mic, offer, call started at the gateway, answer set. Null when it stopped being wanted. */
export async function connectLive(input: ConnectInput): Promise<LiveConnection | null> {
  // Before the peer starts its audio: the speaker, with Bluetooth allowed (modules/huddle-audio).
  configureHuddleAudio();
  // iOS's voice processing does the echo cancelling, noise suppression and gain the desktop asks for.
  const mic = await mediaDevices.getUserMedia({ audio: true, video: false }).catch(() => null);
  if (!mic) throw new MicDeniedError();
  if (!input.wanted()) {
    mic.getTracks().forEach((t) => t.stop());
    return null;
  }
  input.mark?.('mic');

  const pc = new RTCPeerConnection({});
  const track = mic.getAudioTracks()[0];
  if (track) pc.addTransceiver(track, { direction: 'sendrecv' });
  else pc.addTransceiver('audio', { direction: 'sendrecv' });
  // The event channel is made before the offer, as GPT-Live expects.
  const dc: Channel = pc.createDataChannel('oai-events');

  let closed = false;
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
    mic.getTracks().forEach((t) => t.stop());
    // Through the gateway a call is hung up by closing its socket (2026-12-02).
    gatewayClose?.();
  };

  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'connected') input.mark?.('connected');
    if (pc.connectionState === 'failed' && !closed) input.onLost();
  });
  let listener: ((event: LiveServerEvent) => void) | null = null;
  const waiting: LiveServerEvent[] = [];
  dc.addEventListener('message', (e) => {
    let event: LiveServerEvent;
    try {
      event = JSON.parse(String((e as { data?: unknown }).data)) as LiveServerEvent;
    } catch {
      return;
    }
    if (listener) listener(event);
    else waiting.push(event);
  });
  dc.addEventListener('close', () => {
    if (!closed) input.onLost();
  });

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
        if (!closed) input.onGatewayEnd(end.reason, end.final);
      },
      WebSocketImpl: WebSocket as never,
    });
    gatewayClose = call.close;
    if (!input.wanted()) {
      close();
      return null;
    }
    input.mark?.('answer');
    console.info(`[huddle] GPT-Live call ${call.sessionId}, voice ${input.voice}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: call.sdp });
    return {
      sessionId: call.sessionId,
      mic,
      send: (event) => {
        if (closed || dc.readyState !== 'open') return false;
        dc.send(JSON.stringify(event));
        return true;
      },
      levels: () => levelsOf(pc),
      connected: () => !closed && pc.connectionState === 'connected' && dc.readyState === 'open',
      listen: (onEvent) => {
        listener = onEvent;
        for (const event of waiting.splice(0)) onEvent(event);
      },
      close,
    };
  } catch (err) {
    close();
    throw err;
  }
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
