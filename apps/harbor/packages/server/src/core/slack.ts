import { createHash } from 'node:crypto';
import {
  CONNECTION_KIND,
  SLACK_CONNECTION,
  isConnectionMember,
  type Attribution,
  type Message,
  type SlackChannel,
  type SlackIdentity,
  type SlackInstall,
  type SlackMirror,
  type SlackStatus,
  type Space,
  slackPermalink,
  attachmentLinks,
  withoutAttachments,
} from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { canInstallSlack, canManageSlackMirror, enforce } from '../policy.js';
import { SLACK_BOT_SCOPES, SLACK_TOKEN_GONE, SLACK_USER_SCOPES, SlackApiError, type SlackApi, type SlackPerson, type SlackWho } from '../slack/api.js';
import { fromSlack, toSlack } from '../slack/text.js';
import type { StoredSlackIdentity, StoredSlackInstall, StoredSlackMirror, StoredSlackOutbound } from '../store.js';
import { SlackDuplicate, slackSourceOf, type Feed } from './feed.js';
import type { Assets } from './assets.js';
import type { Imports } from './imports.js';
import type { ActorCtx, Kernel } from './kernel.js';
import type { Spaces } from './spaces.js';

// Slack channels (spec §8 Slack channels, 2026-12-10, "external slack
// channel" in rowboat): Rowboat's own Slack app, not a space connection
// (Ramnique: "skip users logging in through Composio ... people should
// connect their slack identities directly in spaces as a first-class
// feature"). Three things live here.
//
// Identities and installs: a person signs in with Slack to connect their own
// identity, an org admin signs in to install the app (which connects them
// too). Tokens are sealed under the deployment's key, bound to the org and to
// whose they are, and never leave Harbor.
//
// Slack → space: the deployment hands each verified event to the org whose
// space mirrors its channel. A message is posted as the member who connected
// that Slack user, or as the mirror's own member carrying the Slack author,
// as imported history does. Every mention in it is flattened.
//
// Space → Slack: a message posted in a mirrored space is queued in the post's
// own transaction (Feed), and a worker sends it after the commit, one per
// channel at a time, as its author's identity or as the bot under their name.
// Slack echoes every post back as an event: an event for a channel waits for
// any send to that channel in flight, so by then the message's Slack
// timestamp is recorded and the echo is recognised. That leans on one
// instance (AGENTS.md, Ship), like the rest of Harbor's workers.

export interface SlackDeps {
  api: SlackApi;
  /** This org's id: a sign-in's state names it, and Slack's redirect is refused in any other org. */
  orgId: string;
  /** Seals a token under the deployment's key, bound to the org and `scope`; throws when the deployment cannot seal. */
  seal(secret: string, scope: string): string;
  unseal(sealed: string, scope: string): string;
  /** Where Slack sends the browser back after a sign-in: one address for the whole deployment, as configured on the Slack app. */
  redirectUri(): string;
}

export interface SlackOptions {
  /** How often queued messages are looked for (default 1s): Slack takes about one post a second per channel. */
  tickMs?: number;
  /** Test knob: the wait between asks of where an uploaded file was shared (default 700ms). */
  shareWaitMs?: number;
}

const DEFAULT_TICK_MS = 1_000;
/** How many times, and how far apart, an uploaded file's message is looked for before its echo is left to say. */
const SHARE_TRIES = 4;
const SHARE_WAIT_MS = 700;
/** Slack events one pass posts. */
const INBOUND_PER_PASS = 50;
/** Messages one pass looks at: at most one per channel is sent. */
const OUTBOUND_PER_PASS = 100;
/** Tries before a message is given up on and its thread is told. */
const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 5 * 60_000;
/** How long a Slack user's name is kept before it is read again. */
const PEOPLE_TTL_MS = 60 * 60_000;
/** Slack errors that mean the bot no longer has the channel. */
const CHANNEL_GONE = new Set(['channel_not_found', 'not_in_channel', 'is_archived', 'restricted_action']);
/** The same errors on a person's own token: that person cannot post there, which says nothing of the bot. */
const PERSONAL_CHANNEL_REFUSALS = new Set(['channel_not_found', 'not_in_channel', 'restricted_action', 'cant_post_in_channel']);

const identityScope = (memberId: string, teamId: string) => `slack-identity:${memberId}:${teamId}`;
const installScope = (teamId: string) => `slack-install:${teamId}`;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** Slack's Events API envelope, as far as Harbor reads it. */
export interface SlackEnvelope {
  type: string;
  team_id?: string;
  api_app_id?: string;
  event_id?: string;
  challenge?: string;
  event?: Record<string, unknown>;
}

/** The envelope in a request body, or undefined when it is not one. */
export function parseSlackEnvelope(body: string): SlackEnvelope | undefined {
  try {
    const json: unknown = JSON.parse(body);
    if (!isRecord(json) || typeof json.type !== 'string') return undefined;
    return {
      type: json.type,
      ...(str(json.team_id) ? { team_id: str(json.team_id)! } : {}),
      ...(str(json.api_app_id) ? { api_app_id: str(json.api_app_id)! } : {}),
      ...(str(json.event_id) ? { event_id: str(json.event_id)! } : {}),
      ...(str(json.challenge) ? { challenge: str(json.challenge)! } : {}),
      ...(isRecord(json.event) ? { event: json.event } : {}),
    };
  } catch {
    return undefined;
  }
}

/** What a mirrored channel's message carries that decides what happens to it. */
function messageOf(event: Record<string, unknown>) {
  return {
    channel: str(event.channel),
    ts: str(event.ts),
    threadTs: str(event.thread_ts),
    user: str(event.user),
    botId: str(event.bot_id),
    appId: str(event.app_id),
    subtype: str(event.subtype),
    text: typeof event.text === 'string' ? event.text : '',
    username: str(event.username) ?? (isRecord(event.bot_profile) ? str(event.bot_profile.name) : undefined),
    files: Array.isArray(event.files) ? event.files.filter(isRecord) : [],
  };
}

/** Message kinds mirrored from Slack: a plain message, a reply also sent to the channel, a file with its words, another app's post. Edits and deletions are not built. */
const MIRRORED_SUBTYPES = new Set([undefined, 'thread_broadcast', 'file_share', 'bot_message', 'me_message']);

export class Slack {
  private deps: SlackDeps | undefined;
  private options: SlackOptions = {};
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private again = false;
  /** Mirrored spaces and their mirror's member, so a post in any other space costs no read. */
  private mirrored = new Map<string, string>();
  private loaded = false;
  /** The send to each mirrored space's channel in flight, which an event for that channel waits out (no echo). */
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly people = new Map<string, { at: number; person: SlackPerson }>();
  /**
   * Files a person's own token posted, by Slack file id, until their message's ts is known (2026-12-22). Slack answers
   * an upload with file ids, not the message, so its echo is recognised by its files. Kept in memory: the echo is read
   * in the pass after the send (drive), on this one instance (AGENTS.md, Ship); `fileShare` usually records the ts first.
   */
  private readonly sentFiles = new Map<string, { spaceId: string; messageId: string }>();

  constructor(
    private readonly k: Kernel,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
    private readonly imports: Imports,
    private readonly assets: Assets,
  ) {}

  attach(deps: SlackDeps, options: SlackOptions = {}): void {
    this.deps = deps;
    this.options = options;
    this.feed.attachMirror({
      queue: (space, message) => this.queue(space, message),
      queued: () => void this.tick(),
    });
  }

  get available(): boolean {
    return this.deps !== undefined;
  }

  async start(): Promise<void> {
    if (!this.deps || this.timer) return;
    await this.loadMirrored();
    if (this.k.readOnly) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? DEFAULT_TICK_MS);
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.again = false;
    await this.ticking;
  }

  private requireDeps(): SlackDeps {
    if (!this.deps) throw new HarborError('invalid_request', 'This Rowboat server has no Slack app: its operator has not set one up');
    return this.deps;
  }

  private async loadMirrored(): Promise<void> {
    this.mirrored = new Map((await this.k.store.listSlackMirrors()).map((m) => [m.spaceId, m.memberId]));
    this.loaded = true;
  }

  // --- identities and installs -------------------------------------------------------

  async status(ctx: ActorCtx): Promise<SlackStatus> {
    if (!this.deps) return { available: false, identities: [], installs: [] };
    const identities = await this.k.store.listSlackIdentities(ctx.memberId);
    const installs = await this.k.store.listSlackInstalls();
    return { available: true, identities: identities.map(identityWire), installs: installs.map(installWire) };
  }

  /** A person's own sign-in: only ever for the caller, so nobody can make someone else post as them. */
  async connect(ctx: ActorCtx): Promise<{ authorizeUrl: string }> {
    const deps = this.requireDeps();
    const member = await this.k.store.getMember(ctx.memberId);
    if (ctx.agent || member?.kind !== 'human') throw new HarborError('forbidden', 'only a person connects their own Slack identity');
    this.k.guardWrite();
    deps.seal('', identityScope(ctx.memberId, 'check')); // a deployment that cannot seal holds no token: refused before Slack is asked
    const state = deps.api.signState({ orgId: deps.orgId, memberId: ctx.memberId, kind: 'identity' });
    return { authorizeUrl: deps.api.authorizeUrl({ state, redirectUri: deps.redirectUri(), botScopes: [], userScopes: SLACK_USER_SCOPES }) };
  }

  async install(ctx: ActorCtx): Promise<{ authorizeUrl: string }> {
    const deps = this.requireDeps();
    const member = await this.k.store.getMember(ctx.memberId);
    if (ctx.agent || member?.kind !== 'human') throw new HarborError('forbidden', 'a person installs the Slack app, signed in to Slack');
    enforce(canInstallSlack(member));
    this.k.guardWrite();
    deps.seal('', installScope('check'));
    const state = deps.api.signState({ orgId: deps.orgId, memberId: ctx.memberId, kind: 'install' });
    return { authorizeUrl: deps.api.authorizeUrl({ state, redirectUri: deps.redirectUri(), botScopes: SLACK_BOT_SCOPES, userScopes: SLACK_USER_SCOPES }) };
  }

  /**
   * Slack sent the browser back. The state is the credential: signed by this
   * app, naming this org and the member who asked. Answers what to tell the
   * person on the page Slack lands them on.
   */
  async complete(query: { code?: string; state?: string; error?: string }): Promise<{ ok: boolean; message: string }> {
    const deps = this.requireDeps();
    if (query.error) return { ok: false, message: query.error === 'access_denied' ? 'Slack sign-in was cancelled.' : `Slack refused the sign-in (${query.error}).` };
    const state = query.state ? deps.api.readState(query.state) : undefined;
    if (!state || state.orgId !== deps.orgId || !query.code) return { ok: false, message: 'This Slack sign-in link is invalid or expired. Start again from Rowboat.' };
    this.k.guardWrite();
    const member = await this.k.store.getMember(state.memberId);
    if (!member || member.kind !== 'human' || member.removedAt || member.deactivatedAt) return { ok: false, message: 'That Rowboat account is no longer active here.' };
    if (state.kind === 'install' && canInstallSlack(member)) return { ok: false, message: 'Only an org admin can add Rowboat to Slack.' };
    const result = await deps.api.exchange(query.code, deps.redirectUri());
    // Whatever Slack granted goes back unless the sign-in is kept whole.
    const giveBack = async () => {
      for (const token of [result.bot?.token, result.user?.token]) if (token) await deps.api.revoke(token).catch(() => undefined);
    };
    if (!result.user) {
      await giveBack();
      return { ok: false, message: 'Slack did not sign you in. Try again.' };
    }
    // The person who finished the sign-in must be the one who started it, for an install too (Ramnique's review,
    // 2026-12-10): a forwarded install link would otherwise add someone else's workspace to this org.
    const verified = await this.verifyIdentity(member.id, result.user.token);
    if (!verified.ok) {
      await giveBack();
      return verified;
    }
    let installed: StoredSlackInstall | undefined;
    if (state.kind === 'install') {
      if (!result.bot) {
        await giveBack();
        return { ok: false, message: 'Slack did not add the Rowboat bot. Try again.' };
      }
      const who = await deps.api.who(result.bot.token);
      installed = {
        teamId: result.team.id,
        teamName: result.team.name || who.teamName,
        domain: who.domain,
        botUserId: result.bot.userId,
        sealedBotToken: deps.seal(result.bot.token, installScope(result.team.id)),
        status: 'active',
        installedBy: member.id,
        installedAt: this.k.now(),
      };
      await this.k.store.putSlackInstall(installed);
      // Mirrors broken by an uninstall or a revoked bot work again on the new token.
      for (const mirror of await this.k.store.listSlackMirrors()) {
        if (mirror.teamId === installed.teamId && mirror.status === 'failed') {
          const { problem: _problem, ...rest } = mirror;
          await this.k.store.putSlackMirror({ ...rest, status: 'active' });
        }
      }
    }
    const connected = await this.saveIdentity(member.id, result.user.token, verified);
    if (!connected.ok) return installed ? { ok: true, message: `Rowboat was added to ${installed.teamName}. ${connected.message}` } : connected;
    return { ok: true, message: installed ? `Rowboat was added to ${installed.teamName}, and your Slack account is connected.` : connected.message };
  }

  /**
   * Whether a Slack sign-in is the member's own: the Slack account's email
   * must be the one they sign in to Rowboat with (2026-12-10, Ramnique: "match
   * on email"), so a link sent to someone else connects and installs nothing.
   */
  private async verifyIdentity(memberId: string, token: string): Promise<{ ok: true; who: SlackWho; person: SlackPerson } | { ok: false; message: string }> {
    const deps = this.requireDeps();
    const who = await deps.api.who(token);
    const person = await deps.api.ownProfile(token).catch(() => undefined);
    const email = await this.k.store.getProfileEmail(memberId);
    if (!email || !person?.email || person.email.trim().toLowerCase() !== email) {
      return {
        ok: false,
        message: !email
          ? 'Your Rowboat account has no email to match a Slack account against.'
          : `That Slack account's email is not ${email}, the one you sign in to Rowboat with. Sign in to Slack as ${email}.`,
      };
    }
    return { ok: true, who, person };
  }

  /** Keeps a verified identity, unless another member of the org holds that Slack user; a refused token is given back to Slack. */
  private async saveIdentity(memberId: string, token: string, { who, person }: { who: SlackWho; person: SlackPerson }): Promise<{ ok: boolean; message: string }> {
    const deps = this.requireDeps();
    const holder = await this.k.store.findSlackIdentityByUser(who.teamId, who.userId);
    if (holder && holder.memberId !== memberId) {
      // A Slack user belongs to one member of an org: the new token is given back, not kept.
      await deps.api.revoke(token).catch(() => undefined);
      return { ok: false, message: 'That Slack account is already connected to someone else in this org. They can disconnect it first.' };
    }
    const previous = await this.k.store.getSlackIdentity(memberId, who.teamId);
    if (previous && previous.userId !== who.userId) await deps.api.revoke(deps.unseal(previous.sealedToken, identityScope(memberId, who.teamId))).catch(() => undefined);
    const identity: StoredSlackIdentity = {
      memberId,
      teamId: who.teamId,
      teamName: who.teamName,
      domain: who.domain,
      userId: who.userId,
      name: person.name,
      ...(person.image ? { image: person.image } : {}),
      sealedToken: deps.seal(token, identityScope(memberId, who.teamId)),
      status: 'active',
      connectedAt: this.k.now(),
    };
    await this.k.store.putSlackIdentity(identity);
    // Their imported history becomes theirs (spec §13 Slack identity linking, amended 2026-12-10).
    await this.imports.linkConnected(memberId, identity.domain, identity.userId).catch((e: unknown) =>
      console.log('[harbor] slack: could not link imported history', { memberId, error: (e as Error).message }),
    );
    return { ok: true, message: `Your Slack account in ${identity.teamName} is connected.` };
  }

  async disconnect(ctx: ActorCtx, teamId: string): Promise<void> {
    this.k.guardWrite();
    const identity = await this.k.store.getSlackIdentity(ctx.memberId, teamId);
    if (!identity) return;
    if (this.deps) await this.deps.api.revoke(this.deps.unseal(identity.sealedToken, identityScope(ctx.memberId, teamId))).catch(() => undefined);
    await this.k.store.deleteSlackIdentity(ctx.memberId, teamId);
  }

  async removeInstall(ctx: ActorCtx, teamId: string): Promise<void> {
    enforce(canInstallSlack(await this.k.store.getMember(ctx.memberId)));
    this.k.guardWrite();
    const install = await this.k.store.getSlackInstall(teamId);
    if (!install) return;
    if ((await this.k.store.listSlackMirrors()).some((m) => m.teamId === teamId)) {
      throw new HarborError('invalid_request', `Spaces still mirror channels in ${install.teamName}: stop mirroring them first`);
    }
    if (this.deps) await this.deps.api.revoke(this.deps.unseal(install.sealedBotToken, installScope(teamId))).catch(() => undefined);
    await this.k.store.deleteSlackInstall(teamId);
  }

  async channels(ctx: ActorCtx, teamId: string, search?: string): Promise<SlackChannel[]> {
    enforce(canInstallSlack(await this.k.store.getMember(ctx.memberId)));
    const { token } = await this.activeInstall(teamId);
    const deps = this.requireDeps();
    const found = await this.slack(() => deps.api.channels(token));
    const q = search?.trim().replace(/^#/, '').toLowerCase();
    return found
      .filter((c) => !c.archived && (!q || c.name.toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 200)
      .map(({ archived: _archived, ...c }) => c);
  }

  private async activeInstall(teamId: string): Promise<{ install: StoredSlackInstall; token: string }> {
    const deps = this.requireDeps();
    const install = await this.k.store.getSlackInstall(teamId);
    if (!install) throw new HarborError('not_found', 'Rowboat is not installed in that Slack workspace');
    if (install.status !== 'active') throw new HarborError('invalid_request', `Rowboat's access to ${install.teamName} ended: an admin can add it to Slack again`);
    return { install, token: deps.unseal(install.sealedBotToken, installScope(teamId)) };
  }

  /** A Slack call whose refusal is said to the caller in Slack's words. */
  private async slack<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof SlackApiError) {
        if (err.code === 'ratelimited') throw new HarborError('rate_limited', 'Slack is busy: try again in a moment');
        throw new HarborError('invalid_request', `Slack refused: ${err.code}`);
      }
      throw new HarborError('internal', `Slack could not be reached: ${(err as Error).message}`);
    }
  }

  // --- mirrors -----------------------------------------------------------------------

  async getMirror(ctx: ActorCtx, spaceId: string): Promise<{ mirror: SlackMirror | null; available: boolean }> {
    await this.k.requireMember(ctx, spaceId);
    const mirror = await this.k.store.getSlackMirror(spaceId);
    return { mirror: mirror ? await this.mirrorWire(mirror) : null, available: this.deps !== undefined };
  }

  async setMirror(ctx: ActorCtx, spaceId: string, input: { workspaceId: string; channelId: string; actingMode: Attribution['actingMode']; agentName?: string }): Promise<SlackMirror> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageSlackMirror(await this.k.store.getMember(ctx.memberId), space));
    const deps = this.requireDeps();
    this.k.guardWrite();
    if (space.archived) throw new HarborError('invalid_request', 'an archived space mirrors nothing: unarchive it first');
    const { install, token } = await this.activeInstall(input.workspaceId);
    let channel = await this.channelFor(token, input.channelId);
    if (!channel.member) {
      if (channel.private || channel.shared) throw new HarborError('invalid_request', `Rowboat is not in #${channel.name}: invite it there in Slack first (/invite @Rowboat)`);
      await this.slack(() => deps.api.join(token, channel.id));
      channel = { ...channel, member: true };
    }
    const taken = await this.k.store.findSlackMirror(install.teamId, channel.id);
    if (taken && taken.spaceId !== spaceId) throw new HarborError('invalid_request', `#${channel.name} is already mirrored to another space`);
    const existing = await this.k.store.getSlackMirror(spaceId);
    if (existing && existing.teamId === install.teamId && existing.channelId === channel.id && existing.status === 'active') return this.mirrorWire(existing);
    const name = `#${channel.name}`;
    // The same channel again repairs a failed mirror and keeps its member. Another channel is another member
    // (Ramnique's review, 2026-12-10): the old one's posts stay under the old channel's name, and every open client
    // sees the space's Slack member change, which is what makes it read where its messages now go.
    const same = existing && existing.teamId === install.teamId && existing.channelId === channel.id;
    let memberId: string;
    let made: string | undefined;
    if (same) memberId = existing.memberId;
    else {
      const member = await this.spaces.createAgent({ displayName: name, ownerId: ctx.memberId, agentKind: CONNECTION_KIND, agentConnection: SLACK_CONNECTION });
      memberId = made = member.id;
      await this.spaces.addConnectionMember(spaceId, member.id, this.k.attributionOf(ctx, input));
    }
    const mirror: StoredSlackMirror = {
      spaceId,
      teamId: install.teamId,
      channelId: channel.id,
      channelName: channel.name,
      shared: channel.shared,
      memberId,
      status: 'active',
      createdBy: ctx.memberId,
      createdAt: this.k.now(),
    };
    try {
      if (existing) await this.k.store.deleteSlackMirror(spaceId); // what was queued for the old channel is not sent to the new one
      await this.k.store.putSlackMirror(mirror);
    } catch (err) {
      if (made) await this.spaces.deactivateAgent(made).catch(() => undefined);
      // Another org's space mirrors it: one channel, one space, across the deployment.
      if (/unique|duplicate/i.test((err as Error).message)) throw new HarborError('invalid_request', `#${channel.name} is already mirrored to another space`);
      throw err;
    }
    this.mirrored.set(spaceId, memberId);
    if (existing && !same) {
      await this.say(existing, `This space no longer mirrors #${existing.channelName}.`).catch(() => undefined);
      await this.spaces.deactivateAgent(existing.memberId);
    }
    const where = channel.shared ? `#${channel.name}, a channel shared with another company,` : `#${channel.name}`;
    await this.say(mirror, `This space now mirrors ${where} in ${install.teamName}'s Slack. Everything posted here goes to that channel, and what is said there shows up here.`);
    return this.mirrorWire(mirror);
  }

  async removeMirror(ctx: ActorCtx, spaceId: string): Promise<void> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageSlackMirror(await this.k.store.getMember(ctx.memberId), space));
    this.k.guardWrite();
    const mirror = await this.k.store.getSlackMirror(spaceId);
    if (!mirror) return;
    await this.say(mirror, `This space no longer mirrors #${mirror.channelName}.`).catch(() => undefined);
    await this.k.store.deleteSlackMirror(spaceId);
    this.mirrored.delete(spaceId);
    await this.spaces.deactivateAgent(mirror.memberId);
  }

  /** What a space's deletion leaves: its rows cascade, its mirror's member is retired after (service.deleteSpace). */
  async forSpace(spaceId: string): Promise<StoredSlackMirror | undefined> {
    return this.k.store.getSlackMirror(spaceId);
  }
  async cleanUp(mirror: StoredSlackMirror | undefined): Promise<void> {
    if (!mirror) return;
    this.mirrored.delete(mirror.spaceId);
    await this.spaces.deactivateAgent(mirror.memberId).catch(() => undefined);
  }

  private async channelFor(token: string, channelId: string) {
    const deps = this.requireDeps();
    try {
      return await deps.api.channel(token, channelId);
    } catch (err) {
      if (err instanceof SlackApiError && err.code === 'channel_not_found') {
        throw new HarborError('invalid_request', 'Rowboat cannot see that channel: if it is private or shared, invite Rowboat to it in Slack first (/invite @Rowboat)');
      }
      return this.slack(() => Promise.reject(err));
    }
  }

  /** The mirror's member says something in its space: never sent to Slack (queue skips its posts). */
  private async say(mirror: StoredSlackMirror, body: string, threadRoot?: string): Promise<void> {
    await this.feed.postMessage({ memberId: mirror.memberId, agent: true }, mirror.spaceId, { body, actingMode: 'direct', ...(threadRoot ? { threadRoot } : {}) });
  }

  private async failMirror(mirror: StoredSlackMirror, problem: string): Promise<void> {
    const current = await this.k.store.getSlackMirror(mirror.spaceId);
    if (!current || current.status === 'failed') return;
    await this.k.store.putSlackMirror({ ...current, status: 'failed', problem });
    // Said once, since the silence after it would otherwise read as nothing happening.
    await this.say(current, `Messages here stopped going to #${current.channelName}: ${problem} An admin can fix it in this space's settings, under Slack channel.`).catch(() => undefined);
  }

  // --- Slack → space -----------------------------------------------------------------

  /**
   * A request to Slack's events address, as sent: its signature is checked
   * here, Slack's address check is answered with its challenge, and an event
   * is taken into the inbox and answered at once; the worker posts it
   * (`receive`). Slack waits three seconds for the answer (Ramnique's review,
   * 2026-12-10), and posting may wait on a send in flight and on Slack for
   * the names it mentions. A deployment routes each request to the org whose
   * space mirrors its channel, and that org checks it again.
   */
  async request(raw: { timestamp: string | undefined; signature: string | undefined; body: string }): Promise<{ ok: true } | { challenge: string }> {
    // The same answer for a server without Slack and a bad signature: nothing here to probe.
    if (!this.deps || !this.deps.api.verify(raw)) throw new HarborError('unauthorized', 'the request is not signed by Slack');
    const envelope = parseSlackEnvelope(raw.body);
    if (!envelope) throw new HarborError('invalid_request', 'not a Slack event');
    if (envelope.type === 'url_verification') return { challenge: envelope.challenge ?? '' };
    if (envelope.type !== 'event_callback' || this.k.readOnly) return { ok: true };
    // Slack's retries carry the same event id; one without an id is keyed by its bytes.
    const eventId = envelope.event_id ?? `body:${createHash('sha256').update(raw.body).digest('hex')}`;
    if (await this.k.store.insertSlackInbound(eventId, envelope, this.k.now())) void this.tick();
    return { ok: true };
  }

  /**
   * One event from Slack, already verified (the deployment, or http.ts on a
   * single org). An event for a channel no space here mirrors, or of a kind
   * not mirrored, is dropped quietly: Slack sends the app everything it can see.
   */
  async receive(envelope: SlackEnvelope): Promise<void> {
    if (!this.deps || this.k.readOnly || envelope.type !== 'event_callback' || !envelope.team_id || !isRecord(envelope.event)) return;
    const event = envelope.event;
    const teamId = envelope.team_id;
    switch (event.type) {
      case 'message':
        return this.receiveMessage(teamId, envelope.api_app_id, event);
      case 'tokens_revoked': {
        const tokens = isRecord(event.tokens) ? event.tokens : {};
        const users = Array.isArray(tokens.oauth) ? tokens.oauth.filter((u): u is string => typeof u === 'string') : [];
        const bots = Array.isArray(tokens.bot) ? tokens.bot.filter((u): u is string => typeof u === 'string') : [];
        for (const identity of await this.k.store.listSlackIdentitiesIn(teamId)) {
          if (users.includes(identity.userId)) await this.k.store.putSlackIdentity({ ...identity, status: 'broken' });
        }
        const install = await this.k.store.getSlackInstall(teamId);
        if (install && bots.includes(install.botUserId)) await this.breakInstall(install, 'Slack revoked Rowboat\'s access.');
        return;
      }
      case 'app_uninstalled': {
        for (const identity of await this.k.store.listSlackIdentitiesIn(teamId)) await this.k.store.putSlackIdentity({ ...identity, status: 'broken' });
        const install = await this.k.store.getSlackInstall(teamId);
        if (install) await this.breakInstall(install, 'Rowboat was removed from that Slack workspace.');
        return;
      }
      case 'channel_left':
      case 'group_left':
      case 'channel_archive':
      case 'group_archive': {
        const channel = str(event.channel);
        const mirror = channel ? await this.k.store.findSlackMirror(teamId, channel) : undefined;
        if (mirror) await this.failMirror(mirror, event.type.endsWith('archive') ? 'the Slack channel was archived.' : 'Rowboat was removed from the Slack channel.');
        return;
      }
      default:
        return;
    }
  }

  private async breakInstall(install: StoredSlackInstall, problem: string): Promise<void> {
    if (install.status !== 'broken') await this.k.store.putSlackInstall({ ...install, status: 'broken' });
    for (const mirror of await this.k.store.listSlackMirrors()) if (mirror.teamId === install.teamId) await this.failMirror(mirror, problem);
  }

  private async receiveMessage(teamId: string, appId: string | undefined, event: Record<string, unknown>): Promise<void> {
    const m = messageOf(event);
    if (!m.channel || !m.ts || !MIRRORED_SUBTYPES.has(m.subtype)) return;
    const mirror = await this.k.store.findSlackMirror(teamId, m.channel);
    if (!mirror) return;
    const space = await this.k.store.getSpace(mirror.spaceId);
    if (!space || space.archived) return;
    const install = await this.k.store.getSlackInstall(teamId);
    // Ours, whichever token posted it: the bot itself, or anything our app sent.
    if (install && m.user === install.botUserId) return;
    if (appId && m.appId === appId) return;
    // A send to this channel in flight records its Slack timestamp before this looks (no echo).
    await this.inflight.get(mirror.spaceId);
    if (await this.k.store.findSlackMirrorMessage(mirror.spaceId, m.ts)) return;
    // Files this space sent, whose message's ts was not known yet: this is that message (sendFiles).
    const sent = m.files.map((f) => this.sentFiles.get(String(f.id))).find((s) => s?.spaceId === mirror.spaceId);
    if (sent) {
      for (const f of m.files) this.sentFiles.delete(String(f.id));
      const message = await this.k.store.getMessage(mirror.spaceId, sent.messageId);
      if (message && install) await this.recordSent(message, install, m.channel, m.ts, m.threadTs && m.threadTs !== m.ts ? m.threadTs : undefined);
      return;
    }
    const token = install?.status === 'active' ? this.deps!.unseal(install.sealedBotToken, installScope(teamId)) : undefined;
    const mentioned = [...m.text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((x) => x[1]!).slice(0, 10);
    const names = new Map<string, string>();
    for (const id of mentioned) {
      const known = await this.person(teamId, id, token);
      if (known) names.set(id, known.name);
    }
    let body = fromSlack(m.text, (id) => names.get(id));
    const files = m.files.map((f) => ({ name: str(f.name) ?? str(f.title) ?? 'file', url: str(f.permalink) })).filter((f) => f.url);
    if (files.length) body = [body, ...files.map((f) => `📎 [${f.name.replace(/[[\]]/g, '')}](${f.url})`)].filter(Boolean).join('\n');
    if (!body.trim()) return;
    // A reply lands in its Slack thread's Rowboat thread; a reply in a Slack thread this space never saw starts one.
    const inThread = m.threadTs && m.threadTs !== m.ts ? m.threadTs : undefined;
    const root = inThread ? await this.k.store.findSlackThreadRoot(mirror.spaceId, inThread) : undefined;
    const domain = install?.domain ?? '';
    const permalink = slackPermalink(domain, m.channel, m.ts, inThread);
    const source = {
      direction: 'in' as const,
      workspace: { id: teamId, domain },
      channelId: m.channel,
      ts: m.ts,
      ...(inThread ? { threadTs: inThread } : {}),
      ...(permalink ? { permalink } : {}),
    };
    const holder = m.user ? await this.k.store.findSlackIdentityByUser(teamId, m.user) : undefined;
    const author = holder ? await this.k.store.getMember(holder.memberId) : undefined;
    const asMember = author && !author.removedAt && !author.deactivatedAt && (await this.k.store.getMembership(mirror.spaceId, author.id));
    let ctx: ActorCtx;
    let slackAuthor: Attribution['slack'] | undefined;
    if (asMember) ctx = { memberId: author.id };
    else {
      ctx = { memberId: mirror.memberId, agent: true };
      const name = m.user ? ((await this.person(teamId, m.user, token))?.name ?? 'Slack user') : (m.username ?? 'Slack app');
      slackAuthor = { workspace: domain || teamId, channelId: m.channel, userId: m.user ?? m.botId ?? 'unknown', name, timestamp: m.ts };
    }
    try {
      await this.feed.postMessage(ctx, mirror.spaceId, { body, actingMode: 'direct', ...(root ? { threadRoot: root } : {}) }, { slack: { source, ...(slackAuthor ? { author: slackAuthor } : {}) } });
    } catch (err) {
      // A redelivery that raced the first: the timestamp is already this space's.
      if (err instanceof SlackDuplicate) return;
      throw err;
    }
  }

  /** A Slack user's name and picture, read with the bot's token and kept an hour. */
  private async person(teamId: string, userId: string, botToken: string | undefined): Promise<SlackPerson | undefined> {
    const key = `${teamId}/${userId}`;
    const cached = this.people.get(key);
    if (cached && Date.now() - cached.at < PEOPLE_TTL_MS) return cached.person;
    const holder = await this.k.store.findSlackIdentityByUser(teamId, userId);
    if (holder) return { name: holder.name, ...(holder.image ? { image: holder.image } : {}), bot: false };
    if (!botToken || !this.deps) return undefined;
    try {
      const person = await this.deps.api.user(botToken, userId);
      this.people.set(key, { at: Date.now(), person });
      return person;
    } catch {
      return undefined;
    }
  }

  // --- space → Slack -----------------------------------------------------------------

  /**
   * Called by Feed inside a post's transaction: a message in a mirrored space
   * is queued with it, so a post that commits is never lost before it is
   * sent. Not sent: what came from Slack, the mirror's own notes, cards
   * (polls, approvals, entries, tasks, proposals, sign-in requests), and a
   * connected app's updates, which are Rowboat's own workings, and a message
   * handing over secrets.
   */
  private async queue(space: Space, message: Message): Promise<boolean> {
    if (!this.deps || !this.loaded) return false;
    const mirrorMember = this.mirrored.get(space.id);
    if (!mirrorMember || message.author.memberId === mirrorMember || message.author.slack) return false;
    if (message.poll || message.approval || message.calendarEntry || message.task || message.chartProposal || message.browserLogin || message.secrets) return false;
    if (isConnectionMember(await this.k.store.getMember(message.author.memberId))) return false;
    await this.k.store.enqueueSlackOutbound(space.id, message.id, this.k.now());
    return true;
  }

  private tick(): Promise<void> {
    if (!this.timer) return Promise.resolve();
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = this.drive()
      .catch((err) => console.log('[harbor] slack: pass failed', (err as Error).message))
      .finally(() => {
        this.ticking = undefined;
        if (this.again && this.timer) {
          this.again = false;
          void this.tick();
        }
      });
    return this.ticking;
  }

  private async drive(): Promise<void> {
    if (!this.deps || this.k.readOnly) return;
    // What Slack sent, in the order it came. A pass's sends finish before the next pass reads the inbox, so an echo
    // of a message this space sent finds its Slack id recorded.
    for (const inbound of await this.k.store.listSlackInbound(INBOUND_PER_PASS)) {
      try {
        await this.receive(inbound.envelope as SlackEnvelope);
        await this.k.store.deleteSlackInbound(inbound.eventId);
      } catch (err) {
        const attempts = inbound.attempts + 1;
        console.log('[harbor] slack: event failed', { eventId: inbound.eventId, attempts, error: (err as Error).message });
        if (attempts >= MAX_ATTEMPTS) await this.k.store.deleteSlackInbound(inbound.eventId);
        else await this.k.store.retrySlackInbound(inbound.eventId, attempts);
      }
    }
    const due = await this.k.store.listDueSlackOutbound(this.k.now(), OUTBOUND_PER_PASS);
    // One per channel per pass, oldest first: Slack's pace, and a thread's order.
    const first = new Map<string, StoredSlackOutbound>();
    for (const o of due) if (!first.has(o.spaceId)) first.set(o.spaceId, o);
    await Promise.all([...first.values()].map((o) => {
      const sending = this.send(o).catch((err) => console.log('[harbor] slack: send failed', { spaceId: o.spaceId, error: (err as Error).message }));
      this.inflight.set(o.spaceId, sending);
      return sending.finally(() => {
        if (this.inflight.get(o.spaceId) === sending) this.inflight.delete(o.spaceId);
      });
    }));
  }

  private async send(o: StoredSlackOutbound): Promise<void> {
    const deps = this.requireDeps();
    const done = () => this.k.store.deleteSlackOutbound(o.spaceId, o.messageId);
    const mirror = await this.k.store.getSlackMirror(o.spaceId);
    const message = await this.k.store.getMessage(o.spaceId, o.messageId);
    if (!mirror || mirror.status !== 'active' || !message || message.deletedAt) return done();
    const install = await this.k.store.getSlackInstall(mirror.teamId);
    if (!install || install.status !== 'active') return done();
    const author = await this.k.store.getMember(message.author.memberId);
    const identities = await this.k.store.listSlackIdentitiesIn(mirror.teamId);
    const own = author?.kind === 'human' && !o.viaBot ? identities.find((i) => i.memberId === author.id && i.status === 'active') : undefined;
    const users = new Map(identities.filter((i) => i.status === 'active').map((i) => [i.memberId, i.userId]));
    // A space's files go to Slack as files (2026-12-22, Harsh: "images are broken"): a link to one is a Rowboat address
    // no one in Slack can open. The text goes with them, as one Slack message.
    const attachments = attachmentLinks(message.body, o.spaceId);
    const text = toSlack(attachments.length ? withoutAttachments(message.body, o.spaceId) : message.body, (memberId) => users.get(memberId));
    const rootId = message.threadRoot;
    // A reply goes in its thread's Slack thread: its root's, or, for a root that never reached Slack, the first reply that did.
    const threadTs = rootId ? await this.k.store.findSlackThreadTs(o.spaceId, rootId) : undefined;
    const name = author?.displayName ?? 'Someone';
    const botToken = deps.unseal(install.sealedBotToken, installScope(install.teamId));
    if (attachments.length) return this.sendFiles(o, { mirror, install, own, botToken, message, text, threadTs, name, attachments });
    let ts: string;
    try {
      const posted = own
        ? await deps.api.post(deps.unseal(own.sealedToken, identityScope(own.memberId, own.teamId)), { channel: mirror.channelId, text, ...(threadTs ? { threadTs } : {}) })
        : await deps.api.post(botToken, {
            channel: mirror.channelId,
            text,
            ...(threadTs ? { threadTs } : {}),
            username: `${name.slice(0, 60)} (via Rowboat)`,
            ...(author?.avatarUrl ? { iconUrl: author.avatarUrl } : {}),
          });
      ts = posted.ts;
    } catch (err) {
      return this.failed(o, mirror, install, own, err);
    }
    await this.recordSent(message, install, mirror.channelId, ts, threadTs);
    await done();
  }

  /** A sent message's Slack counterpart: kept, and told to an open thread now; every later read carries it (Feed.foldPage). */
  private async recordSent(message: Message, install: StoredSlackInstall, channelId: string, ts: string, threadTs: string | undefined): Promise<void> {
    const permalink = slackPermalink(install.domain, channelId, ts, threadTs);
    const row = {
      spaceId: message.spaceId,
      messageId: message.id,
      ...(message.threadRoot ? { rootId: message.threadRoot } : {}),
      direction: 'out' as const,
      teamId: install.teamId,
      domain: install.domain,
      channelId,
      ts,
      ...(threadTs ? { threadTs } : {}),
      ...(permalink ? { permalink } : {}),
    };
    if (!(await this.k.store.putSlackMirrorMessage(row))) return;
    this.k.hub.publish(message.spaceId, { kind: 'slack_source', spaceId: message.spaceId, messageId: message.id, slackSource: slackSourceOf(row) });
  }

  /**
   * A message with files: uploaded and shared as one Slack message with its text, as its author's own account or the
   * bot's. An upload carries no display name, so the bot's says who wrote it in its first line. Its ts comes from where
   * Slack shared the file, or from its echo (sentFiles).
   */
  private async sendFiles(o: StoredSlackOutbound, input: {
    mirror: StoredSlackMirror; install: StoredSlackInstall; own: StoredSlackIdentity | undefined; botToken: string; message: Message;
    text: string; threadTs: string | undefined; name: string; attachments: Array<{ hash: string; name: string }>;
  }): Promise<void> {
    const deps = this.requireDeps();
    const { mirror, install, own, botToken, message, threadTs, name } = input;
    const files: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const a of input.attachments) {
      const blob = await this.assets.blobBytes(o.spaceId, a.hash);
      if (blob) files.push({ name: a.name, bytes: blob.bytes });
    }
    const byline = `*${name.slice(0, 60)} (via Rowboat)*`;
    const text = own ? input.text : [byline, input.text].filter(Boolean).join('\n');
    if (!files.length) return this.sendTextFallback(o, { ...input, text: input.text, note: input.attachments.map((a) => a.name) });
    let fileIds: string[];
    try {
      const token = own ? deps.unseal(own.sealedToken, identityScope(own.memberId, own.teamId)) : botToken;
      ({ fileIds } = await deps.api.upload(token, { channel: mirror.channelId, ...(threadTs ? { threadTs } : {}), text, files }));
    } catch (err) {
      const code = err instanceof SlackApiError ? err.code : '';
      // Connected before Rowboat asked to post files as them: the bot posts it, and their identity stands.
      if (own && code === 'missing_scope') return this.k.store.retrySlackOutbound(o.spaceId, o.messageId, o.attempts, this.k.now(), true);
      // An install made before the bot could post files: the text goes, and says what stayed in Rowboat.
      if (!own && code === 'missing_scope') return this.sendTextFallback(o, { ...input, text: input.text, note: input.attachments.map((a) => a.name) });
      return this.failed(o, mirror, install, own, err);
    }
    for (const id of fileIds) this.sentFiles.set(id, { spaceId: o.spaceId, messageId: message.id });
    const shared = await this.sharedAt(botToken, fileIds[0]!, mirror.channelId);
    if (shared) {
      for (const id of fileIds) this.sentFiles.delete(id);
      await this.recordSent(message, install, mirror.channelId, shared.ts, shared.threadTs ?? threadTs);
    }
    await this.k.store.deleteSlackOutbound(o.spaceId, o.messageId);
  }

  /** Where Slack shared a file: asked a few times, since sharing finishes just after the upload returns. */
  private async sharedAt(botToken: string, fileId: string, channel: string): Promise<{ ts: string; threadTs?: string } | undefined> {
    const deps = this.requireDeps();
    for (let i = 0; i < SHARE_TRIES; i++) {
      const share = await deps.api.fileShare(botToken, fileId, channel).catch(() => undefined);
      if (share) return share;
      await new Promise((r) => setTimeout(r, this.options.shareWaitMs ?? SHARE_WAIT_MS));
    }
    return undefined;
  }

  /** The text alone, naming the files that stayed in Rowboat: for a bot that may not post files, or files gone from the space. */
  private async sendTextFallback(o: StoredSlackOutbound, input: {
    mirror: StoredSlackMirror; install: StoredSlackInstall; own: StoredSlackIdentity | undefined; botToken: string; message: Message;
    text: string; threadTs: string | undefined; name: string; note: string[];
  }): Promise<void> {
    const deps = this.requireDeps();
    const { mirror, install, own, botToken, message, threadTs, name } = input;
    const text = [input.text, ...input.note.map((n) => `📎 ${n} (in Rowboat)`)].filter(Boolean).join('\n');
    let ts: string;
    try {
      ts = (own
        ? await deps.api.post(deps.unseal(own.sealedToken, identityScope(own.memberId, own.teamId)), { channel: mirror.channelId, text, ...(threadTs ? { threadTs } : {}) })
        : await deps.api.post(botToken, { channel: mirror.channelId, text, ...(threadTs ? { threadTs } : {}), username: `${name.slice(0, 60)} (via Rowboat)` })).ts;
    } catch (err) {
      return this.failed(o, mirror, install, own, err);
    }
    await this.recordSent(message, install, mirror.channelId, ts, threadTs);
    await this.k.store.deleteSlackOutbound(o.spaceId, o.messageId);
  }

  private async failed(o: StoredSlackOutbound, mirror: StoredSlackMirror, install: StoredSlackInstall, own: StoredSlackIdentity | undefined, err: unknown): Promise<void> {
    const code = err instanceof SlackApiError ? err.code : 'unreachable';
    if (err instanceof SlackApiError && err.code === 'ratelimited') {
      return this.k.store.retrySlackOutbound(o.spaceId, o.messageId, o.attempts, this.later(err.retryAfterMs ?? 30_000));
    }
    if (own && PERSONAL_CHANNEL_REFUSALS.has(code)) {
      // The author's own account cannot post there (a private channel they are not in): the bot sends it, and the
      // mirror stands (Ramnique's review, 2026-12-10). Only the bot's own refusal says the mirror lost the channel.
      return this.k.store.retrySlackOutbound(o.spaceId, o.messageId, o.attempts, this.k.now(), true);
    }
    if (own && SLACK_TOKEN_GONE.has(code)) {
      // Their token ended: they are told in their settings, and this message goes out as the bot at once.
      await this.k.store.putSlackIdentity({ ...own, status: 'broken' });
      return this.k.store.retrySlackOutbound(o.spaceId, o.messageId, o.attempts, this.k.now());
    }
    if (!own && SLACK_TOKEN_GONE.has(code)) {
      await this.breakInstall(install, 'Slack ended Rowboat\'s access.');
      return this.k.store.deleteSlackOutbound(o.spaceId, o.messageId);
    }
    if (CHANNEL_GONE.has(code)) {
      await this.failMirror(mirror, code === 'is_archived' ? 'the Slack channel was archived.' : 'Rowboat is no longer in the Slack channel.');
      return this.k.store.deleteSlackOutbound(o.spaceId, o.messageId);
    }
    const attempts = o.attempts + 1;
    if (attempts < MAX_ATTEMPTS) {
      const backoff = Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** o.attempts);
      return this.k.store.retrySlackOutbound(o.spaceId, o.messageId, attempts, this.later(backoff));
    }
    await this.k.store.deleteSlackOutbound(o.spaceId, o.messageId);
    const message = await this.k.store.getMessage(o.spaceId, o.messageId);
    const root = message?.threadRoot ?? message?.id;
    await this.say(mirror, `That message did not reach #${mirror.channelName} in Slack (${code}).`, root).catch(() => undefined);
  }

  /** A time `ms` after the kernel's now, on the clock `listDueSlackOutbound` compares with. */
  private later(ms: number): string {
    return new Date(Date.parse(this.k.now()) + ms).toISOString();
  }

  private async mirrorWire(m: StoredSlackMirror): Promise<SlackMirror> {
    const install = await this.k.store.getSlackInstall(m.teamId);
    return {
      spaceId: m.spaceId,
      workspace: { id: m.teamId, name: install?.teamName ?? m.teamId, domain: install?.domain ?? '' },
      channel: { id: m.channelId, name: m.channelName, shared: m.shared },
      memberId: m.memberId,
      status: m.status,
      ...(m.problem ? { problem: m.problem } : {}),
      createdBy: m.createdBy,
      createdAt: m.createdAt,
    };
  }
}

function identityWire(i: StoredSlackIdentity): SlackIdentity {
  return {
    workspace: { id: i.teamId, name: i.teamName, domain: i.domain },
    userId: i.userId,
    name: i.name,
    ...(i.image ? { image: i.image } : {}),
    status: i.status,
    connectedAt: i.connectedAt,
  };
}

function installWire(i: StoredSlackInstall): SlackInstall {
  return { workspace: { id: i.teamId, name: i.teamName, domain: i.domain }, status: i.status, installedBy: i.installedBy, installedAt: i.installedAt };
}
