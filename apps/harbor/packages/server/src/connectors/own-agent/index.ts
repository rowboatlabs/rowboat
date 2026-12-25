import type { Invocation, Member, Message, ServerFrame, Space, SpaceConnection } from '@rowboat/spaces-protocol';
import { monotonicFactory } from 'ulid';
import type { BillingAccounts } from '../../billing.js';
import type { OwnAgentRunner } from '../../core/invocations.js';
import type { ActorCtx } from '../../core/kernel.js';
import { HarborError } from '../../errors.js';
import { assertSealingConfigured, seal, unseal } from '../../sealing.js';
import type { HarborService } from '../../service.js';
import { isHomeOf } from '../../policy.js';
import type { Store } from '../../store.js';
import { ownKeyModels, type SpaceAgentModels, type WebSearchRequest } from '../space-agent/models.js';
import { requestMessage } from '../space-agent/prompt.js';
import { spaceAgentTools } from '../space-agent/tools.js';
import { failureLine, runHostedTurn } from '../space-agent/turn.js';
import type { LookInput, LookOutcome } from './looks.js';
import { LOOK_MESSAGES_MAX, lookMessage, ownAgentPrompt } from './prompt.js';

// People's own agents, run by Harbor (spec §8 Your Rowboat on the server,
// 2026-12-24, "Home" in rowboat; Arjun: "it's essentially a proxy for me ...
// it's not a separate member that everyone sees"). A person addresses theirs
// with `[@rowboat](#rowboat-server)` and Harbor runs one turn of the agent
// loop as that person: it reads with their access and what it posts is
// theirs, attributed "via Rowboat". There is no agent member, so there is no
// connector per agent as for a space's agent (../space-agent/): this one
// runner carries out every person's work for the org.
//
// The work is an invocation (core/invocations.ts `ownAgentAsked`) whose
// `agentId` is the person, so it queues, shows as working, stops and fails
// as any agent's does. Harbor hands each to `deliver` as it becomes pending,
// never to a connection; a list every minute picks up what a restart or a
// missed hand-over left.
//
// One conversation is one thread, as for a space's agent: each thread keeps
// the id of its last turn under the person's id, and the next turn's context
// is that turn. A chain is cut after MAX_CHAINED_TURNS.
//
// Who pays is the person: on a deployment that bills, a gateway key minted
// for their Rowboat account the first time they ask and kept sealed; with an
// org's own key (core/model-key.ts) the org's, as for its space agents; on a
// deployment that names its own model, that deployment's.

const LIST_EVERY_MS = 60_000;
const MAX_CHAINED_TURNS = 20;
const ACTIVITY_EVERY_MS = 5_000;

interface ThreadRecord {
  lastTurnId?: string;
  chained?: number;
  /** The last offset this agent was told about, so the next turn hears only what is new. */
  deliveredOffset?: number;
}

export interface OwnAgentsDeps {
  store: Store;
  service: HarborService;
  orgId: string;
  /** The org's public address, with its scheme: links in what tools answer. */
  orgUrl(): string;
  /** The model a space's agent runs on: a person's own agent runs on the same. */
  models: SpaceAgentModels;
  /** Present on a deployment that bills: each person's gateway key is minted for their own account. */
  billing?: Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey'>;
  /** For tests: how often wait_for_reply looks. */
  pollMs?: number;
}

const NO_ACCOUNT = 'your Rowboat on the server bills to your Rowboat account, and you have none here.';

/** Sealed under a binding of its own, so it can never be read as an agent member's platform credential. */
const keyBinding = (memberId: string) => `${memberId}#own-agent`;

export class OwnAgents implements OwnAgentRunner {
  private readonly running = new Map<string, { done: Promise<void>; abort: AbortController }>();
  /** One mint at a time per person: two turns starting together share one key. */
  private readonly minting = new Map<string, Promise<string>>();
  private readonly ids = monotonicFactory();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly deps: OwnAgentsDeps) {}

  start(): this {
    void this.boot();
    this.timer = setInterval(() => void this.list(), LIST_EVERY_MS);
    return this;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    for (const { abort } of this.running.values()) abort.abort();
    await Promise.allSettled([...this.running.values()].map((r) => r.done));
  }

  /** From Harbor, after the commit that made it so: work that became pending, or a stop. */
  deliver(frame: ServerFrame): void {
    if (frame.kind === 'invocation') this.intake(frame.invocation);
    if (frame.kind === 'invocation_stop') this.running.get(frame.invocationId)?.abort.abort();
  }

  /**
   * Why a turn for this person could not be paid for, if it could not: the
   * same reading `credential` makes when a turn starts, without minting.
   * Asked when they turn on answering mentions (core/invocations.ts
   * `setOwnAgent`), so the switch is refused once instead of every mention
   * failing in front of whoever asked.
   */
  async unpayable(person: Member): Promise<string | undefined> {
    const { billing, store, service } = this.deps;
    if (!billing || (await service.orgModelForTurn()) || (await this.kept(person.id)) !== undefined) return undefined;
    return billing.accountFor(await store.listIdentitiesOf(person.id)) ? undefined : `Y${NO_ACCOUNT.slice(1)}`;
  }

  private async boot(): Promise<void> {
    for (const invocation of await this.quietly(() => this.deps.service.listOwnAgentInvocations(), [])) {
      // A turn a previous run started may have half-acted (posted, written a file): it ends, and the person asks again.
      if (invocation.state === 'working' && !this.running.has(invocation.id)) {
        await this.fail(invocation, 'Harbor restarted while I worked on this, so it may be half done. Check the thread and files, then ask me again.');
      } else if (invocation.state === 'pending') this.intake(invocation);
    }
  }

  private async list(): Promise<void> {
    for (const invocation of await this.quietly(() => this.deps.service.listOwnAgentInvocations(), [])) {
      if (invocation.state === 'pending') this.intake(invocation);
    }
  }

  private ctxOf(invocation: Invocation): ActorCtx {
    return { memberId: invocation.agentId, ownAgent: true };
  }

  private intake(invocation: Invocation): void {
    if (this.stopped || !invocation.ownAgent || invocation.state !== 'pending' || invocation.steers || this.running.has(invocation.id)) return;
    const abort = new AbortController();
    const done = (async () => {
      try {
        await this.deps.service.acknowledgeInvocation(this.ctxOf(invocation), invocation.id);
      } catch {
        return; // cancelled on its way, or taken
      }
      await this.run(invocation, abort.signal);
    })()
      .catch(async (err) => {
        this.log('turn failed unexpectedly', { id: invocation.id, error: (err as Error).message });
        await this.fail(invocation, `Something went wrong: ${(err as Error).message}`);
      })
      .finally(() => this.running.delete(invocation.id));
    this.running.set(invocation.id, { done, abort });
  }

  private async run(invocation: Invocation, signal: AbortSignal): Promise<void> {
    const { store, service } = this.deps;
    const ctx = this.ctxOf(invocation);
    const { spaceId, threadRootId } = invocation.conversation;
    await this.report(invocation, 'reading the thread');

    const person = await store.getMember(invocation.agentId);
    if (!person || person.kind !== 'human' || person.removedAt || person.deactivatedAt) return this.fail(invocation, 'Its person is no longer in this org.');
    // Direct messages too: it is asked wherever its person can post, their notes to self included.
    const space: Space | undefined = (await service.listSpaces(ctx, { includeDirect: true, includeHome: true })).find((s) => s.id === spaceId);
    if (!space) return this.fail(invocation, 'You are not in this space any more.');
    const members = await service.listMembers(ctx, spaceId);
    const names = new Map(members.map((m) => [m.id, m.displayName]));
    // Someone who mentioned the person, where they have their agent answer mentions; absent when the person asked themselves.
    const askedBy = invocation.trigger.authorId === person.id ? undefined : members.find((m) => m.id === invocation.trigger.authorId) ?? (await store.getMember(invocation.trigger.authorId));

    const record = ((await store.getConnectionThread(person.id, spaceId, threadRootId)) ?? {}) as ThreadRecord;
    const trigger = await this.quietly(() => service.getMessage(ctx, spaceId, invocation.trigger.messageId), undefined);
    const context = await this.unheard(ctx, invocation, trigger, record.deliveredOffset);

    let funds: Awaited<ReturnType<OwnAgents['funding']>>;
    try {
      funds = await this.funding(person);
    } catch (err) {
      return this.fail(invocation, err instanceof HarborError ? err.message : `I could not run: ${(err as Error).message}`);
    }
    const { own, credential, search } = funds;
    // In their Home (2026-12-24), where everything they type reaches it.
    const home = person.home === true && isHomeOf(space, person.id);

    let lastActivity = 0;
    const activity = (line: string) => {
      if (Date.now() - lastActivity < ACTIVITY_EVERY_MS) return;
      lastActivity = Date.now();
      void this.report(invocation, line);
    };
    const chained = record.lastTurnId && (record.chained ?? 0) < MAX_CHAINED_TURNS;
    const { turnId, outcome } = await runHostedTurn({
      store,
      spaceId,
      agentId: person.id,
      systemPrompt: ownAgentPrompt({ person, space, orgName: service.org.name, members, webSearch: search !== undefined, ...(askedBy ? { askedBy } : {}), ...(home ? { home } : {}), ...(await this.ownApps(ctx, person)) }),
      model: { descriptor: own?.descriptor ?? this.deps.models.descriptor, registry: own?.registry ?? this.deps.models.registry(credential) },
      tools: (repo) => spaceAgentTools({
        env: { agent: person, ctx, service, orgUrl: this.deps.orgUrl() },
        asPerson: { ctx },
        spaceId,
        turnRepo: repo,
        threadRootId,
        ...(search ? { search: (request: WebSearchRequest, stop: AbortSignal) => search(credential, request, stop) } : {}),
        ...(this.deps.pollMs !== undefined ? { pollMs: this.deps.pollMs } : {}),
        activity,
      }),
      input: requestMessage({ invocation, agentId: person.id, context, names, now: new Date().toISOString() }),
      ...(chained ? { previousTurnId: record.lastTurnId! } : {}),
      nextId: () => this.ids(),
      signal,
      log: (message, detail) => this.log(message, detail),
    });
    await store.putConnectionThread(person.id, spaceId, threadRootId, {
      lastTurnId: turnId,
      chained: chained ? (record.chained ?? 0) + 1 : 1,
      deliveredOffset: Math.max(record.deliveredOffset ?? 0, trigger?.offset ?? 0),
    } satisfies ThreadRecord, service.now());

    if (outcome.status === 'completed') {
      await service.updateInvocation(ctx, invocation.id, { state: 'done' });
      return;
    }
    if (outcome.status === 'cancelled') {
      await this.quietly(() => service.updateInvocation(ctx, invocation.id, { state: 'cancelled' }), undefined);
      return;
    }
    if (outcome.status === 'failed') return this.fail(invocation, failureLine(outcome.error, outcome.code, own !== undefined).replace('the Rowboat account this agent bills to', 'your Rowboat account'));
    // Suspended: no tool of this agent waits on a person inside the loop, so this is not expected.
    return this.fail(invocation, 'I stopped waiting on something I cannot ask for here. Ask me again.');
  }

  /**
   * A look across its person's spaces (looks.ts, 2026-12-24): a turn nobody
   * asked for, with no invocation, kept with their Home. It is handed what
   * was said in the stretch by anyone but its person, the newest of it, and
   * runs only when there is something: a look that finds nothing new costs
   * no model call.
   */
  async look(memberId: string, input: LookInput, signal: AbortSignal): Promise<LookOutcome> {
    if (this.stopped) return { status: 'cancelled' };
    const { store, service } = this.deps;
    const person = await store.getMember(memberId);
    // Its person turned their agent off, or its looking (2026-12-25: its own switch, `proactive`), or left: what was said is not kept for a later look.
    if (!person || person.kind !== 'human' || !person.home || !person.proactive || person.removedAt || person.deactivatedAt) return { status: 'nothing' };
    const ctx: ActorCtx = { memberId, ownAgent: true };
    // Their Home, where it reports: made as they turned the agent on, and here if that left none.
    const home = (await service.openHome(ctx)).space;
    const spaces = (await service.listSpaces(ctx, { includeDirect: true })).filter((s) => s.id !== home.id && !s.archived);
    const found = await store.listMessagesSaidSince({ spaceIds: spaces.map((s) => s.id), after: input.since, upTo: input.upTo, exceptAuthor: memberId, limit: LOOK_MESSAGES_MAX + 1 });
    if (found.length === 0) return { status: 'nothing' };
    const fresh = found.slice(0, LOOK_MESSAGES_MAX).reverse();
    const bySpace = spaces
      .map((space) => ({ space, messages: fresh.filter((m) => m.spaceId === space.id) }))
      .filter((s) => s.messages.length > 0);

    let funds: Awaited<ReturnType<OwnAgents['funding']>>;
    try {
      funds = await this.funding(person);
    } catch (err) {
      return { status: 'failed', error: (err as Error).message };
    }
    const { own, credential, search } = funds;
    const names = new Map((await service.listOrgMembers(ctx)).map((m) => [m.id, m.displayName]));

    const abort = new AbortController();
    const stop = () => abort.abort();
    signal.addEventListener('abort', stop, { once: true });
    let settle!: () => void;
    const key = `look:${memberId}:${this.ids()}`;
    this.running.set(key, { done: new Promise<void>((resolve) => (settle = resolve)), abort });
    try {
      const { turnId, outcome } = await runHostedTurn({
        store,
        spaceId: home.id,
        agentId: person.id,
        systemPrompt: ownAgentPrompt({ person, space: home, orgName: service.org.name, members: [person], webSearch: search !== undefined, home: true, ...(await this.ownApps(ctx, person)) }),
        model: { descriptor: own?.descriptor ?? this.deps.models.descriptor, registry: own?.registry ?? this.deps.models.registry(credential) },
        tools: (repo) => spaceAgentTools({
          env: { agent: person, ctx, service, orgUrl: this.deps.orgUrl() },
          asPerson: { ctx },
          spaceId: home.id,
          turnRepo: repo,
          ...(search ? { search: (request: WebSearchRequest, halt: AbortSignal) => search(credential, request, halt) } : {}),
          ...(this.deps.pollMs !== undefined ? { pollMs: this.deps.pollMs } : {}),
          activity: () => {},
        }),
        input: lookMessage({ person, home, spaces: bySpace, more: found.length > LOOK_MESSAGES_MAX, names, orgAddress: service.org.address, now: new Date().toISOString() }),
        nextId: () => this.ids(),
        signal: abort.signal,
        log: (message, detail) => this.log(message, detail),
      });
      if (outcome.status === 'completed') return { status: 'completed', turnId };
      if (outcome.status === 'cancelled') return signal.aborted ? { status: 'failed', turnId, error: 'the look took longer than it may' } : { status: 'cancelled', turnId };
      if (outcome.status === 'failed') return { status: 'failed', turnId, error: failureLine(outcome.error, outcome.code, own !== undefined) };
      return { status: 'failed', turnId, error: 'the look stopped waiting on something it cannot ask for' };
    } finally {
      signal.removeEventListener('abort', stop);
      this.running.delete(key);
      settle();
    }
  }

  /**
   * What a turn for this person runs on and who pays (the header above): the
   * org's own model where it has one (2026-12-20, core/model-key.ts), read as
   * the turn starts, with no key minted for the person; else their gateway
   * key. Throws a HarborError saying why when there is no way to pay.
   */
  private async funding(person: Member): Promise<{ own?: ReturnType<typeof ownKeyModels>; credential?: string; search?: NonNullable<SpaceAgentModels['search']> }> {
    const orgModel = await this.deps.service.orgModelForTurn();
    const own = orgModel ? ownKeyModels({ baseUrl: orgModel.baseUrl, apiKey: orgModel.key, model: orgModel.model }) : undefined;
    const credential = own ? await this.kept(person.id) : await this.credential(person);
    // Web search is the backend's, on the person's gateway key (2026-12-17): offered where there is one to bill.
    const search = credential !== undefined || !this.deps.billing ? this.deps.models.search?.bind(this.deps.models) : undefined;
    return { ...(own ? { own } : {}), ...(credential !== undefined ? { credential } : {}), ...(search ? { search } : {}) };
  }

  /** The person's gateway key if one was ever minted, unsealed for one call. */
  private async kept(memberId: string): Promise<string | undefined> {
    const stored = await this.deps.store.getAgentCredential(memberId);
    return stored ? unseal(stored.sealed, stored.sealedScope ?? this.deps.orgId, keyBinding(memberId)) : undefined;
  }

  /**
   * The key the person's turns call the gateway with: the one kept for them,
   * else minted now for their Rowboat account (the first time they ask), as
   * a space's agent's is minted for whoever turns it on. Undefined on a
   * deployment that names its own model, where nothing is billed per person.
   */
  private async credential(person: Member): Promise<string | undefined> {
    const { billing, store, orgId, service } = this.deps;
    if (!billing) return undefined;
    const kept = await this.kept(person.id);
    if (kept !== undefined) return kept;
    const inFlight = this.minting.get(person.id);
    if (inFlight) return inFlight;
    const work = (async () => {
      const customer = billing.accountFor(await store.listIdentitiesOf(person.id));
      if (!customer) throw new HarborError('invalid_request', `I could not run: ${NO_ACCOUNT}`);
      assertSealingConfigured();
      let key: { key: string; hint: string };
      try {
        key = await billing.mintGatewayKey(customer, { ref: person.id, name: `${person.displayName}'s Rowboat` });
      } catch (err) {
        throw new HarborError('invalid_request', `I could not run: Rowboat could not set this up: ${(err as Error).message}`.slice(0, 300));
      }
      await store.putAgentCredential({ agentId: person.id, sealed: seal(key.key, orgId, keyBinding(person.id)), hint: key.hint, setBy: person.id, setAt: service.now() });
      return key.key;
    })().finally(() => this.minting.delete(person.id));
    this.minting.set(person.id, work);
    return work;
  }

  /** What the thread said since this agent last heard it, before the trigger, never what it posted itself. */
  private async unheard(ctx: ActorCtx, invocation: Invocation, trigger: Message | undefined, deliveredOffset: number | undefined): Promise<Message[]> {
    const { spaceId, threadRootId } = invocation.conversation;
    if (!trigger || trigger.id === threadRootId) return [];
    const after = deliveredOffset ?? 0;
    const page = await this.quietly(() => this.deps.service.listThread(ctx, spaceId, threadRootId, { afterOffset: after, limit: 100 }), undefined);
    if (!page) return [];
    return [page.root, ...page.messages]
      // Its own posts are its person's made through an agent; what the person typed is part of the thread.
      .filter((m) => m.offset > after && m.offset < trigger.offset && !(m.author.memberId === invocation.agentId && m.author.actingMode !== 'direct') && !m.deletedAt)
      .slice(-50);
  }

  private async report(invocation: Invocation, activity: string): Promise<void> {
    await this.quietly(() => this.deps.service.updateInvocation(this.ctxOf(invocation), invocation.id, { state: 'working', activity: activity.slice(0, 200) }), undefined);
  }

  private async fail(invocation: Invocation, error: string): Promise<void> {
    await this.quietly(() => this.deps.service.updateInvocation(this.ctxOf(invocation), invocation.id, { state: 'failed', error: error.slice(0, 1000) }), undefined);
  }

  private log(message: string, detail?: unknown): void {
    if (detail === undefined) console.log('[harbor] own agents:', message);
    else console.log('[harbor] own agents:', message, detail);
  }

  /** The apps its person connected in their Home (2026-12-25), for the prompt; nothing when they have no Home or connected none. */
  private async ownApps(ctx: ActorCtx, person: Member): Promise<{ ownApps?: { homeId: string; connections: SpaceConnection[] } }> {
    if (!person.home) return {};
    const home = await this.deps.store.getHomeSpace(person.id);
    if (!home) return {};
    const connections = await this.quietly(async () => (await this.deps.service.listSpaceConnections(ctx, home.id)).connections, []);
    return connections.length > 0 ? { ownApps: { homeId: home.id, connections } } : {};
  }

  private async quietly<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      this.log('call failed', { error: (err as Error).message });
      return fallback;
    }
  }
}
