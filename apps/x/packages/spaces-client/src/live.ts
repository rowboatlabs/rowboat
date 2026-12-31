import { ServerFrame, type PresenceState } from '@rowboat/spaces-protocol';
import { isSessionCookie, type SpacesSessionCookie } from './client.js';

// The live face, client side: ONE WebSocket per org (CONTRACT.md decision 2),
// per-space subscriptions, offset-based resume. The socket owns reconnection;
// each subscription remembers the last durable offset it saw, so a reconnect
// resubscribes with afterOffset = lastSeen and the server replays exactly the
// gap. Uses the runtime's native WebSocket (Node ≥22, browsers, React Native).
//
// Liveness: a socket that only READS can stay half-open forever — after a
// laptop sleeps or the network path changes, no close event ever arrives, the
// socket reports OPEN, and every event published meanwhile vanishes. The
// server beacons {kind:'ping'} every ~25s, so ANY received frame refreshes
// lastTraffic and prolonged silence means the socket is dead: the watchdog
// bounces it (drop → reconnect → replay from lastOffset). Because timers
// fire immediately after wake, sleep recovery is automatic; bounce() lets the
// host force it (Electron powerMonitor resume).

export type SpacesLiveStatus = 'connecting' | 'open' | 'closed';

export type SpaceFrameHandler = (frame: ServerFrame) => void;

interface Subscription {
  lastOffset: number | undefined; // undefined = live-only (no replay on first subscribe)
  handlers: Set<SpaceFrameHandler>;
}

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
/**
 * One missed server beacon (25s cadence) plus 10s of slack before a silent
 * socket is presumed dead, checked every 5s: a dead socket is found within
 * ~40s. It was 80s on a 15s tick (up to ~95s), and a half-open socket in a
 * visible web tab held an agent's reply that long while the phone's push
 * arrived at once (2026-12-10, measured locally at 86s). A false bounce only
 * costs a reconnect and a replay from the last offset.
 */
const DEFAULT_STALE_AFTER_MS = 35_000;
const DEFAULT_WATCHDOG_TICK_MS = 5_000;
/**
 * Cap on resolving the connection token. The provider chains OAuth discovery
 * + refresh fetches with no timeout of their own; on a bad network (sleep,
 * captive portal) such a fetch can hang FOREVER, and a hung token used to
 * pin `connecting` true permanently — no reconnect, presence silently
 * dropped, and nothing (not even bounce) could revive the client.
 */
const DEFAULT_TOKEN_TIMEOUT_MS = 20_000;

export interface SpacesLiveOptions {
  /** http(s)://host[:port] — same base as the REST client. */
  baseUrl: string;
  /**
   * Static bearer (dev tokens, tests) or a provider, resolved fresh per
   * connection attempt. Or the web app's session cookie: the browser sends it
   * on the upgrade, so no token rides the URL.
   */
  token: string | (() => Promise<string>) | SpacesSessionCookie;
  /** Injection point for tests; defaults to the global WebSocket. */
  webSocketImpl?: typeof WebSocket;
  /** Frame-silence tolerated before the watchdog bounces the socket (test knob). */
  staleAfterMs?: number;
  /** Watchdog cadence (test knob). */
  watchdogTickMs?: number;
  /** Cap on one token resolution before the attempt is abandoned and retried (test knob). */
  tokenTimeoutMs?: number;
}

export class SpacesLive {
  private readonly wsBase: string;
  private readonly token: string | (() => Promise<string>) | SpacesSessionCookie;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly staleAfterMs: number;
  private readonly watchdogTickMs: number;
  private readonly tokenTimeoutMs: number;
  private ws: WebSocket | undefined;
  private connecting = false;
  private subs = new Map<string, Subscription>();
  /**
   * Frames addressed to the MEMBER, not a space (`space_added`, direct
   * messages 2026-09-07): someone else put us into a space we could not have
   * subscribed to yet. No per-space state; a registered handler keeps the
   * socket alive like a subscription does.
   */
  private memberHandlers = new Set<SpaceFrameHandler>();
  private statusHandlers = new Set<(status: SpacesLiveStatus) => void>();
  private attempts = 0;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private lastTraffic = 0;

  constructor(options: SpacesLiveOptions) {
    this.wsBase = options.baseUrl.replace(/\/$/, '').replace(/^http/, 'ws');
    this.token = options.token;
    this.WebSocketImpl = options.webSocketImpl ?? WebSocket;
    this.staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.watchdogTickMs = options.watchdogTickMs ?? DEFAULT_WATCHDOG_TICK_MS;
    this.tokenTimeoutMs = options.tokenTimeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS;
  }

  status: SpacesLiveStatus = 'closed';

  onStatus(handler: (status: SpacesLiveStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  private setStatus(status: SpacesLiveStatus): void {
    this.status = status;
    for (const h of this.statusHandlers) h(status);
  }

  /**
   * Subscribe to a space. `afterOffset` asks for replay of everything after it
   * (pass the last offset your view has seen; omit for live-only). The handler
   * receives every frame scoped to the space, `subscribed` and `error` included.
   */
  subscribe(spaceId: string, handler: SpaceFrameHandler, afterOffset?: number): () => void {
    let sub = this.subs.get(spaceId);
    const isNew = !sub;
    if (!sub) {
      sub = { lastOffset: afterOffset, handlers: new Set() };
      this.subs.set(spaceId, sub);
    } else if (afterOffset !== undefined && (sub.lastOffset === undefined || afterOffset < sub.lastOffset)) {
      sub.lastOffset = afterOffset;
    }
    sub.handlers.add(handler);

    if (isNew && this.ws?.readyState === this.WebSocketImpl.OPEN) {
      this.sendSubscribe(spaceId, sub);
    }
    this.ensureConnected();

    return () => {
      const s = this.subs.get(spaceId);
      if (!s) return;
      s.handlers.delete(handler);
      if (s.handlers.size === 0) {
        this.subs.delete(spaceId);
        if (this.ws?.readyState === this.WebSocketImpl.OPEN) {
          this.ws.send(JSON.stringify({ kind: 'unsubscribe', spaceId }));
        }
      }
    };
  }

  /** Receive member-addressed frames (`space_added`, `read_mark`, `notify`). Keeps the socket connected while registered. */
  onMemberFrame(handler: SpaceFrameHandler): () => void {
    this.memberHandlers.add(handler);
    this.ensureConnected();
    return () => {
      this.memberHandlers.delete(handler);
    };
  }

  private active = false;

  activity(active: boolean): void {
    this.active = active;
    if (this.ws?.readyState === this.WebSocketImpl.OPEN) this.ws.send(JSON.stringify({ kind: 'activity', active }));
    else this.ensureConnected();
  }

  presence(spaceId: string, state: PresenceState, threadRootId?: string, assetId?: string): void {
    if (this.ws?.readyState === this.WebSocketImpl.OPEN) {
      this.ws.send(
        JSON.stringify({
          kind: 'presence', spaceId, state,
          ...(threadRootId !== undefined ? { threadRootId } : {}),
          // The file open in front of the member (2026-12-21, "viewing" in a file's bar).
          ...(assetId !== undefined ? { assetId } : {}),
        }),
      );
    } else {
      // The frame itself is droppable (senders renew), but wanting to send is
      // proof someone needs the socket — an agent's working lease renews every
      // 10s, so a downed connection comes back within a renewal or two instead
      // of staying dark for the whole turn. No-op when already connecting.
      this.ensureConnected();
    }
  }

  /**
   * Send one ephemeral whiteboard frame (scene diff, cursor, idle state).
   * Same posture as presence: silently dropped when the socket is down — the
   * collab loop's periodic full-scene rebroadcast and snapshot reconciliation
   * absorb the gap, so a lost frame costs smoothness, not data.
   */
  whiteboard(spaceId: string, boardId: string, payload: unknown): void {
    if (this.ws?.readyState === this.WebSocketImpl.OPEN) {
      this.ws.send(JSON.stringify({ kind: 'whiteboard', spaceId, boardId, payload }));
    } else {
      this.ensureConnected(); // same posture as presence
    }
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = undefined;
    this.ws?.close();
    this.ws = undefined;
    this.setStatus('closed');
  }

  /**
   * Drop the current socket and reconnect immediately, replaying from the
   * last seen offsets. For moments the host KNOWS the connection is suspect —
   * wake from sleep, a network change — where waiting out the watchdog would
   * leave a silent gap. A no-op when nothing is connected (the reconnect
   * machinery is already on it).
   */
  bounce(): void {
    if (this.closed) return;
    this.attempts = 0;
    if (this.ws) {
      // Straight to a new socket (2026-12-14, the phone coming back from the
      // background): dropSocket's reconnect waits out a backoff first, and a
      // bounce is only called when the host knows now is the time.
      const ws = this.ws;
      this.ws = undefined;
      try {
        ws.close();
      } catch {
        // a torn socket may throw on close; it is already as dead as we need
      }
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
      }
      this.setStatus('connecting');
      this.ensureConnected();
    } else if (!this.connecting) {
      // No socket at all — a failed attempt waiting out its backoff, or a
      // wedged one that died without scheduling a retry. Wake is the moment
      // the host KNOWS the network changed: reconnect now, not in 30s (or
      // never).
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
      }
      this.ensureConnected();
    }
  }

  /** Detach + discard a socket and get reconnection going. Safe on already-dead sockets. */
  private dropSocket(ws: WebSocket): void {
    if (this.ws === ws) this.ws = undefined;
    try {
      ws.close();
    } catch {
      // a torn socket may throw on close; it is already as dead as we need
    }
    if (this.closed) return;
    this.setStatus('connecting');
    this.scheduleReconnect();
  }

  private ensureWatchdog(): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => {
      // After sleep this timer fires promptly on wake, sees the huge silence
      // gap, and bounces — so recovery needs no OS-specific hooks to work.
      const ws = this.ws;
      if (ws) {
        // Covers OPEN-but-silent (half-open after sleep) and stuck mid
        // handshake alike: lastTraffic resets when the attempt starts, so a
        // socket that never reaches OPEN goes just as stale.
        if (Date.now() - this.lastTraffic > this.staleAfterMs) {
          this.attempts = 0;
          this.dropSocket(ws);
        }
        return;
      }
      // No socket, someone wants one (a space subscription or a member-frame
      // handler — same gate as scheduleReconnect), and no attempt is in
      // flight or scheduled: a connect attempt died without arranging its own
      // retry (openSocket threw, a token attempt was abandoned). Self-heal —
      // this state used to be permanent and silently killed all live traffic.
      if (!this.closed && !this.connecting && !this.reconnectTimer && (this.subs.size > 0 || this.memberHandlers.size > 0)) {
        this.ensureConnected();
      }
    }, this.watchdogTickMs);
  }

  private sendSubscribe(spaceId: string, sub: Subscription): void {
    this.ws?.send(
      JSON.stringify({
        kind: 'subscribe',
        spaceId,
        ...(sub.lastOffset !== undefined ? { afterOffset: sub.lastOffset } : {}),
      }),
    );
  }

  private ensureConnected(): void {
    if (this.closed || this.ws || this.connecting) return;
    this.connecting = true;
    this.setStatus('connecting');
    this.ensureWatchdog();
    void (async () => {
      let token: string | undefined;
      try {
        // The timeout guards `connecting` itself: an un-timed-out provider
        // fetch that never settles would pin it true forever, blocking every
        // future attempt. An abandoned attempt just retries with backoff; the
        // provider's own single-flight absorbs the duplicate resolution.
        const credential = this.token;
        const pending = typeof credential === 'string'
          ? undefined
          : isSessionCookie(credential)
            ? credential.ensure().then(() => undefined)
            : credential();
        token =
          pending === undefined
            ? (credential as string)
            : await Promise.race([
                pending,
                new Promise<never>((_, reject) => {
                  const t = setTimeout(() => reject(new Error('token timeout')), this.tokenTimeoutMs);
                  (t as { unref?: () => void }).unref?.();
                }),
              ]);
      } catch {
        // Token source failed (refresh dead → org needs re-login) or hung.
        // Back off like a connection failure so a later re-auth resumes the
        // stream.
        this.connecting = false;
        this.scheduleReconnect();
        return;
      }
      this.connecting = false;
      if (this.closed || this.ws) return;
      try {
        this.openSocket(token === undefined ? `${this.wsBase}/v1/live` : `${this.wsBase}/v1/live?token=${encodeURIComponent(token)}`);
      } catch {
        // Constructor threw (bad URL from a mangled base, a runtime without
        // the impl). Without this the attempt died scheduling nothing.
        this.scheduleReconnect();
      }
    })();
  }

  private openSocket(wsUrl: string): void {
    const ws = new this.WebSocketImpl(wsUrl);
    this.ws = ws;
    // The attempt itself counts as traffic: a handshake stuck in CONNECTING
    // goes stale on the same clock as a silent OPEN socket.
    this.lastTraffic = Date.now();
    this.ensureWatchdog();

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return; // a bounced socket finishing its handshake late
      this.attempts = 0;
      ws.send(JSON.stringify({ kind: 'activity', active: this.active }));
      this.lastTraffic = Date.now();
      this.setStatus('open');
      // Resubscribe everything with the last offsets we saw — replay fills the gap.
      for (const [spaceId, sub] of this.subs) this.sendSubscribe(spaceId, sub);
    });

    ws.addEventListener('message', (event: MessageEvent) => {
      if (this.ws !== ws) return; // frames from a dropped socket must not touch state
      // ANY frame is proof of life — the server's ping beacon included, and
      // frames that fail to parse below still count (bytes arrived).
      this.lastTraffic = Date.now();
      let frame: ServerFrame;
      try {
        frame = ServerFrame.parse(JSON.parse(String(event.data)));
      } catch {
        return; // a frame we don't understand is not a reason to drop the socket
      }
      // Member-addressed frames carry a spaceId but ride no space
      // subscription: someone put us in a space (space_added), our membership
      // of one ended (space_removed — the org already dropped the server-side
      // subscription), one of our own connections moved a read mark
      // (read_mark), or the org decided a message deserves our attention (notify).
      // Org-scoped updates reach members without a space subscription (2026-11-24).
      // agent_presence (2026-10-28): an agent's connector came or went. And on
      // an agent's own key (a local agent, 2026-10-28), its invocations, a stop,
      // and its approvals' decisions.
      if (
        frame.kind === 'profile_updated' || frame.kind === 'space_added' || frame.kind === 'space_removed' || frame.kind === 'read_mark' ||
        frame.kind === 'notify' || frame.kind === 'space_directory_changed' || frame.kind === 'invite_policy_changed' || frame.kind === 'agent_presence' || frame.kind === 'member_presence' ||
        frame.kind === 'invocation' || frame.kind === 'invocation_stop' || frame.kind === 'approval_decided' ||
        // The org chart changed (2026-12-01, "pods, org charts and tasks"; a pod's channel's autonomy too, 2026-12-02): it says only that, since each member's chart is their own to read again.
        frame.kind === 'chart_changed' ||
        // The org's apps changed (2026-12-26, harbor spec §8 Server apps): each client reads the list again.
        frame.kind === 'apps_changed'
      ) {
        for (const h of this.memberHandlers) h(frame);
        return;
      }
      const spaceId = 'spaceId' in frame ? frame.spaceId : undefined;
      if (!spaceId) return;
      const sub = this.subs.get(spaceId);
      if (!sub) return;
      if (frame.kind === 'event') sub.lastOffset = frame.offset;
      // A live-only subscription learns its resume point from the server's
      // acknowledgement (2026-09-11): `fromOffset` is the head it went live
      // at, so a space that stays quiet until the socket blinks resubscribes
      // from there and replays the gap, instead of from "now" with nothing.
      else if (frame.kind === 'subscribed' && sub.lastOffset === undefined) sub.lastOffset = frame.fromOffset;
      for (const h of sub.handlers) h(frame);
    });

    ws.addEventListener('close', () => {
      // A watchdog-dropped socket already dispatched reconnection; its
      // eventual close must not disturb the replacement.
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.closed) return;
      this.setStatus('connecting');
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // close fires after error; reconnect is handled there
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delay = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** this.attempts) * (0.5 + Math.random() * 0.5);
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.subs.size > 0 || this.statusHandlers.size > 0 || this.memberHandlers.size > 0) this.ensureConnected();
    }, delay);
  }
}
