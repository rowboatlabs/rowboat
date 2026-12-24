import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ServerFrame } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { startTestHarbor } from './helpers.js';

// Live-face tests: subscribe/replay/live/presence over a real socket.

let harbor: RunningHarbor;
let spaceId: string;
let readmeId: string;

beforeAll(async () => {
  harbor = await startTestHarbor({
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    seedSpaces: [{ name: 'Live', creator: 'ramnique', assets: [{ path: 'README.md', content: '# Live\n' }] }],
  });
  const spaces = await harbor.service.listSpaces({ memberId: 'ramnique' });
  spaceId = spaces[0]!.id;
  const assets = await harbor.service.listAssets({ memberId: 'ramnique' }, spaceId);
  readmeId = assets.find((a) => a.path === 'README.md')!.id;
});

afterAll(async () => {
  await harbor.close();
});

interface LiveClient {
  frames: ServerFrame[];
  send(frame: unknown): void;
  until(pred: (frames: ServerFrame[]) => boolean, label?: string): Promise<void>;
  close(): void;
}

async function connect(token: string): Promise<LiveClient> {
  const ws = new WebSocket(`ws://localhost:${harbor.port}/v1/live?token=${token}`);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const frames: ServerFrame[] = [];
  let waiters: Array<() => void> = [];
  ws.on('message', (data) => {
    frames.push(JSON.parse(String(data)) as ServerFrame);
    const w = waiters;
    waiters = [];
    for (const fn of w) fn();
  });
  return {
    frames,
    send: (frame) => ws.send(JSON.stringify(frame)),
    async until(pred, label = 'condition') {
      const deadline = Date.now() + 3000;
      while (!pred(frames)) {
        if (Date.now() > deadline) {
          throw new Error(`timeout waiting for ${label}; got: ${JSON.stringify(frames, null, 2)}`);
        }
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 25);
        });
      }
    },
    close: () => ws.close(),
  };
}

function eventFrames(frames: ServerFrame[]) {
  return frames.filter((f): f is Extract<ServerFrame, { kind: 'event' }> => f.kind === 'event');
}

describe('live face', () => {
  it('isolates a malformed protocol frame and continues serving live clients', async () => {
    const ws = new WebSocket(`ws://localhost:${harbor.port}/v1/live?token=dev-ramnique`);
    ws.on('error', () => {});
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const closed = new Promise<number>((resolve) => ws.once('close', resolve));
    try {
      // 2026-11-07: exercise receiver errors below JSON validation; a masked
      // reserved opcode must close this peer without an unhandled error.
      const transport = ws as unknown as { _socket: { write(data: Buffer): void } };
      transport._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
      expect(await closed).toBe(1002);
      const healthy = await connect('dev-ramnique');
      try {
        healthy.send({ kind: 'subscribe', spaceId });
        await healthy.until((frames) => frames.some((frame) => frame.kind === 'subscribed'));
      } finally {
        healthy.close();
      }
    } finally {
      ws.terminate();
    }
  });

  it('rejects upgrades without a token', async () => {
    const ws = new WebSocket(`ws://localhost:${harbor.port}/v1/live`);
    const err = await new Promise<Error>((resolve) => ws.once('error', resolve));
    expect(String(err)).toContain('401');
  });

  it('subscribe with afterOffset 0 replays the full space log, in order, after the subscribed frame', async () => {
    const client = await connect('dev-ramnique');
    client.send({ kind: 'subscribe', spaceId, afterOffset: 0 });
    await client.until((fs) => eventFrames(fs).length >= 3, 'replay of seeded events');

    expect(client.frames.filter(f => 'spaceId' in f && f.spaceId === spaceId)[0]).toMatchObject({ kind: 'subscribed', spaceId, fromOffset: 0 });
    const events = eventFrames(client.frames);
    // Seed produced: ramnique joined, gagan joined, then the README change —
    // the stream is not an object, so nothing else is born with a space.
    expect(events.map((e) => e.event.type)).toEqual(['membership', 'membership', 'change']);
    expect(events.map((e) => e.offset)).toEqual([1, 2, 3]);
    client.close();
  });

  it('subscribe without afterOffset skips replay and goes straight to live', async () => {
    const client = await connect('dev-ramnique');
    client.send({ kind: 'subscribe', spaceId });
    await client.until((fs) => fs.some((f) => f.kind === 'subscribed'), 'subscribed ack');
    const head = client.frames.find((f): f is Extract<ServerFrame, { kind: 'subscribed' }> => f.kind === 'subscribed')!.fromOffset;
    expect(head).toBeGreaterThanOrEqual(2);
    expect(eventFrames(client.frames)).toHaveLength(0);

    await harbor.service.proposeChange({ memberId: 'ramnique' }, spaceId, {
      assetId: readmeId,
      baseVersion: 1,
      newContent: '# Live\nupdated\n',
      actingMode: 'direct',
    });
    await client.until((fs) => eventFrames(fs).length === 1, 'live change event');
    const [ev] = eventFrames(client.frames);
    expect(ev!.offset).toBe(head + 1);
    expect(ev!.event.type).toBe('change');
    client.close();
  });

  it('resume from a mid-stream offset replays only the tail; offsets stay contiguous across replay→live', async () => {
    const head = await harbor.store.head(spaceId);
    const client = await connect('dev-gagan'); // gagan seeded into the space
    client.send({ kind: 'subscribe', spaceId, afterOffset: head - 1 });
    await client.until((fs) => eventFrames(fs).length >= 1, 'tail replay');
    expect(eventFrames(client.frames).map((e) => e.offset)).toEqual([head]);

    await harbor.service.postMessage({ memberId: 'ramnique' }, spaceId, {
      body: 'New root while gagan is live',
      actingMode: 'direct',
    });
    await client.until((fs) => eventFrames(fs).length >= 2, 'live message event');
    const offsets = eventFrames(client.frames).map((e) => e.offset);
    expect(offsets).toEqual([head, head + 1]); // no gaps, no duplicates
    client.close();
  });

  it('subscribing to a space you are not in yields an error frame', async () => {
    const other = await harbor.service.createSpace({ memberId: 'ramnique' }, 'Private');
    const client = await connect('dev-gagan');
    client.send({ kind: 'subscribe', spaceId: other.id });
    await client.until((fs) => fs.some((f) => f.kind === 'error'), 'error frame');
    const err = client.frames.find((f) => f.kind === 'error') as Extract<ServerFrame, { kind: 'error' }>;
    expect(err.code).toBe('forbidden');
    client.close();
  });

  it('the catch-up read is gated at the service: a non-member cannot read the log', async () => {
    const other = await harbor.service.createSpace({ memberId: 'ramnique' }, 'Private log');
    await expect(harbor.service.replay({ memberId: 'gagan' }, other.id, 0)).rejects.toMatchObject({ code: 'forbidden' });
    expect((await harbor.service.replay({ memberId: 'ramnique' }, other.id, 0)).events.map((e) => e.event.type)).toEqual(['membership']);
  });

  it('presence fans out to space subscribers as ephemeral frames', async () => {
    const watcher = await connect('dev-ramnique');
    watcher.send({ kind: 'subscribe', spaceId });
    await watcher.until((fs) => fs.some((f) => f.kind === 'subscribed'), 'watcher subscribed');

    const typer = await connect('dev-gagan');
    typer.send({ kind: 'presence', spaceId, state: 'typing' });
    await watcher.until((fs) => fs.some((f) => f.kind === 'presence'), 'presence frame');
    const presence = watcher.frames.find((f) => f.kind === 'presence') as Extract<ServerFrame, { kind: 'presence' }>;
    expect(presence).toMatchObject({ spaceId, memberId: 'gagan', state: 'typing' });
    expect('offset' in presence).toBe(false);
    expect('threadRootId' in presence).toBe(false); // absent = the stream / space-wide

    // Thread-scoped presence (agent_working on a thread) carries the root id through.
    const threadRootId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    typer.send({ kind: 'presence', spaceId, state: 'agent_working', threadRootId });
    await watcher.until(
      (fs) => fs.some((f) => f.kind === 'presence' && f.state === 'agent_working'),
      'thread-scoped presence frame',
    );
    const scoped = watcher.frames.find(
      (f) => f.kind === 'presence' && f.state === 'agent_working',
    ) as Extract<ServerFrame, { kind: 'presence' }>;
    expect(scoped).toMatchObject({ spaceId, memberId: 'gagan', state: 'agent_working', threadRootId });

    // File-scoped presence (2026-12-21): "viewing" in an open file's bar.
    const assetId = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
    typer.send({ kind: 'presence', spaceId, state: 'viewing', assetId });
    await watcher.until((fs) => fs.some((f) => f.kind === 'presence' && f.state === 'viewing'), 'file-scoped presence frame');
    const onFile = watcher.frames.find((f) => f.kind === 'presence' && f.state === 'viewing') as Extract<ServerFrame, { kind: 'presence' }>;
    expect(onFile).toMatchObject({ spaceId, memberId: 'gagan', state: 'viewing', assetId });
    watcher.close();
    typer.close();
  });

  it('whiteboard frames relay the payload verbatim to space subscribers, stamped with the sender', async () => {
    // A board is a space file; the frame names it by its asset id, never its path.
    const board = await harbor.service.createAsset({ memberId: 'gagan' }, spaceId, {
      path: 'whiteboards/roadmap.excalidraw', newContent: '{}', actingMode: 'direct',
    });
    const boardId = board.asset.id;
    const watcher = await connect('dev-ramnique');
    watcher.send({ kind: 'subscribe', spaceId });
    await watcher.until((fs) => fs.some((f) => f.kind === 'subscribed'), 'watcher subscribed');

    const drawer = await connect('dev-gagan');
    // The payload is opaque to the org — this shape is app-side vocabulary the
    // server must relay untouched, unknown keys and all.
    const payload = { t: 'SCENE_UPDATE', clientId: 'pane-1', elements: [{ id: 'rect-1', version: 3 }] };
    drawer.send({ kind: 'whiteboard', spaceId, boardId, payload });
    await watcher.until((fs) => fs.some((f) => f.kind === 'whiteboard'), 'whiteboard frame');
    const frame = watcher.frames.find((f) => f.kind === 'whiteboard') as Extract<ServerFrame, { kind: 'whiteboard' }>;
    expect(frame).toMatchObject({ spaceId, boardId, memberId: 'gagan' });
    expect(frame.payload).toEqual(payload);
    expect('offset' in frame).toBe(false); // ephemeral: no offset, never replayed
    watcher.close();
    drawer.close();
  });

  it('whiteboard frames to a space you are not in yield a forbidden error', async () => {
    const other = await harbor.service.createSpace({ memberId: 'ramnique' }, 'Private board');
    const board = await harbor.service.createAsset({ memberId: 'ramnique' }, other.id, {
      path: 'whiteboards/x.excalidraw', newContent: '{}', actingMode: 'direct',
    });
    const client = await connect('dev-gagan');
    client.send({ kind: 'whiteboard', spaceId: other.id, boardId: board.asset.id, payload: {} });
    await client.until((fs) => fs.some((f) => f.kind === 'error'), 'error frame');
    const err = client.frames.find((f) => f.kind === 'error') as Extract<ServerFrame, { kind: 'error' }>;
    expect(err.code).toBe('forbidden');
    client.close();
  });

  it('malformed frames get an error frame, not a dropped socket', async () => {
    const client = await connect('dev-ramnique');
    client.send({ kind: 'subscribe' }); // missing spaceId
    await client.until((fs) => fs.some((f) => f.kind === 'error'), 'validation error frame');
    client.send({ kind: 'subscribe', spaceId, afterOffset: 0 });
    await client.until((fs) => fs.some((f) => f.kind === 'subscribed'), 'socket still alive');
    client.close();
  });

  it('backpressure: a peer that stops draining is terminated instead of buffered onto', async () => {
    // Own instance: a tiny ceiling so a few large whiteboard frames trip it.
    const capped = await startTestHarbor({
      seedMembers: [
        { id: 'ramnique', displayName: 'Ramnique' },
        { id: 'gagan', displayName: 'Gagan' },
      ],
      seedSpaces: [{ name: 'Board', creator: 'ramnique' }],
      liveMaxBufferedBytes: 64 * 1024,
    });
    const boardSpace = (await capped.service.listSpaces({ memberId: 'ramnique' }))[0]!.id;
    const stalled = new WebSocket(`ws://localhost:${capped.port}/v1/live?token=dev-gagan`);
    const editor = new WebSocket(`ws://localhost:${capped.port}/v1/live?token=dev-ramnique`);
    try {
      await Promise.all(
        [stalled, editor].map(
          (ws) =>
            new Promise<void>((resolve, reject) => {
              ws.once('open', resolve);
              ws.once('error', reject);
            }),
        ),
      );
      const closed = new Promise<number>((resolve) => stalled.once('close', resolve));
      stalled.send(JSON.stringify({ kind: 'subscribe', spaceId: boardSpace }));
      await new Promise<void>((resolve) => stalled.once('message', () => resolve())); // subscribed
      // Stop reading: the kernel buffers fill, then `ws` queues in process memory.
      (stalled as unknown as { _socket: { pause(): void; resume(): void } })._socket.pause();
      const payload = { t: 'scene', elements: 'x'.repeat(256 * 1024) };
      for (let i = 0; i < 64; i++) {
        editor.send(JSON.stringify({ kind: 'whiteboard', spaceId: boardSpace, boardId: 'boards/b.excalidraw', payload }));
        await new Promise((r) => setTimeout(r, 5));
      }
      (stalled as unknown as { _socket: { resume(): void } })._socket.resume();
      const code = await Promise.race([
        closed,
        new Promise<number>((_, reject) => setTimeout(() => reject(new Error('stalled socket was never terminated')), 5000)),
      ]);
      expect(code).toBe(1006);
      expect(editor.readyState).toBe(WebSocket.OPEN);
    } finally {
      stalled.terminate();
      editor.terminate();
      await capped.close();
    }
  });

  it('heartbeat: ping beacons reach every connection, subscribed or not', async () => {
    // Separate instance so the fast cadence doesn't spam the shared harbor.
    const beating = await startTestHarbor({
      seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }],
      liveHeartbeatMs: 60,
    });
    const ws = new WebSocket(`ws://localhost:${beating.port}/v1/live?token=dev-ramnique`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      const pings: ServerFrame[] = [];
      ws.on('message', (data) => {
        const frame = JSON.parse(String(data)) as ServerFrame;
        if (frame.kind === 'ping') pings.push(frame);
      });
      // No subscribe on purpose: liveness must not depend on having spaces open.
      const deadline = Date.now() + 3_000;
      while (pings.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(pings.length).toBeGreaterThanOrEqual(2);
      expect(pings[0]).toMatchObject({ kind: 'ping', at: expect.any(String) });
    } finally {
      ws.close();
      await beating.close();
    }
  });
});
