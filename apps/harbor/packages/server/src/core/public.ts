import { mentionToken, publicAccessOf, withoutMentions, type Member, type Message, type NewPublicMessage, type PublicAuthor, type PublicMessage, type PublicSpace, type PublicStream, type PublicThread, type Space } from '@rowboat/spaces-protocol';
import { DEV_ISSUER } from '../auth.js';
import { HarborError } from '../errors.js';
import { canBind, canPostPublicly, canReadPublicly, canWriteSpace, enforce } from '../policy.js';
import type { Assets } from './assets.js';
import type { Feed } from './feed.js';
import type { Images } from './images.js';
import type { BindIdentity, Kernel } from './kernel.js';

// Public spaces (2026-12-25, "public showcase" in rowboat): what someone who
// is not in the org may read and post in a space an admin opened to them.
//
// It is a face of its own beside the members' one, not a looser gate on it.
// Nothing here takes an ActorCtx to read, and a visitor who posts gets a
// member row to be the author of it (Member.visitor) and nothing else: no
// membership, so every member's gate refuses them, and no sign-in
// (policy.ts canSignIn), so no route, socket or tool outside this file knows
// them. What leaves is built field by field in `shown`.

const PAGE = 50;

/** Per process, as Harbor runs one per org: enough to stop a flood, not a ledger. */
export const publicLimits = {
  readsPerMinute: 1_200,
  /** One visitor's posts, then everyone's together. */
  postsPerMinute: 6,
  spacePostsPerMinute: 60,
};
const WINDOW_MS = 60_000;
const WINDOWS_MAX = 10_000;

/** Where a member's picture is kept when Harbor keeps it (core/images.ts imageUrl). */
const AVATAR = /\/v1\/images\/([0-9a-f]{64})$/;

type Bytes = Awaited<ReturnType<Assets['serveBlob']>>;

export class PublicSpaces {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly k: Kernel,
    private readonly feed: Feed,
    private readonly assets: Assets,
    private readonly images: Images,
  ) {}

  async readStream(spaceId: string, opts: { beforeOffset?: number } = {}): Promise<PublicStream> {
    const space = await this.readable(spaceId);
    const { rows, hasMore } = page(await this.k.store.listStream(spaceId, { ...opts, limit: PAGE + 1 }));
    return { space: await this.about(space), messages: await this.shown(space, rows), hasMore };
  }

  async readThread(spaceId: string, messageId: string, opts: { beforeOffset?: number } = {}): Promise<PublicThread> {
    const space = await this.readable(spaceId);
    const root = await this.feed.resolveRoot(spaceId, messageId);
    const { rows, hasMore } = page(await this.k.store.listThread(spaceId, root.id, { ...opts, limit: PAGE + 1 }));
    const [first, ...messages] = await this.shown(space, [root, ...rows]);
    return { space: await this.about(space), root: first!, messages, hasMore };
  }

  /** A file a message here links. The space's other files, in its Files, are its members'. */
  async readBlob(spaceId: string, hash: string, name?: string): Promise<Bytes> {
    await this.readable(spaceId);
    if (!(await this.k.store.isLinkedBlob(spaceId, hash))) throw new HarborError('not_found', 'no such file');
    return this.assets.serveBlob(spaceId, hash, name);
  }

  /** The picture of someone who has written here. */
  async readImage(spaceId: string, hash: string): Promise<Omit<Bytes, 'disposition'>> {
    await this.readable(spaceId);
    if (!(await this.k.store.isAuthorPicture(spaceId, hash))) throw new HarborError('not_found', 'no such image');
    return this.images.serveImage(hash);
  }

  /**
   * A visitor's post. Their first makes their row; the switch and the row are
   * read inside the space lock, so a post that raced the admin turning it off
   * or removing them is refused. It addresses no one: its mentions become
   * plain names, and the one it may carry, the space's agent, is written here.
   */
  async post(identity: BindIdentity, spaceId: string, input: NewPublicMessage): Promise<{ message: PublicMessage; agentRefusal?: string }> {
    const space = await this.readable(spaceId);
    enforce(canPostPublicly(space, undefined));
    enforce(canBind(identity, this.k.org));
    this.k.guardWrite();
    // Counted before the row is made, so a flood of first posts makes no rows either.
    this.limit(`post:${identity.iss} ${identity.sub}`, publicLimits.postsPerMinute, 'You’re posting too fast. Try again in a minute.');
    this.limit(`posts:${spaceId}`, publicLimits.spacePostsPerMinute, 'This space is busy. Try again in a minute.');
    const text = withoutMentions(input.body).trim();
    if (!text) throw new HarborError('invalid_request', 'write something to post');

    const batch = this.feed.newBatch();
    const { message, invocations, joined } = await this.k.locked(spaceId, async () => {
      const current = await this.k.requireSpace(spaceId);
      const known = await this.memberOf(identity);
      enforce(canPostPublicly(current, known));
      enforce(canWriteSpace(current));
      if (input.askAgent && !publicAccessOf(current).agents) throw new HarborError('forbidden', 'visitors can’t ask the agent here');
      const visitor = known ?? (await this.admit(identity));
      const agent = input.askAgent ? await this.k.store.getMember(current.agentId!) : undefined;
      const body = agent ? `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} ${text}` : text;
      const posted = await this.feed.postWithin(
        { memberId: visitor.id }, current,
        { body, actingMode: 'direct', ...(input.threadRoot ? { threadRoot: input.threadRoot } : {}) },
        { visitor: true }, batch,
      );
      return { ...posted, joined: known ? undefined : visitor };
    });
    // Before the message's notifications, so an open app knows who wrote it.
    if (joined) await this.k.publishProfile(joined);
    this.feed.settle(space, batch);
    const refusal = invocations.find((i) => i.refusal)?.refusal?.message;
    return { message: (await this.shown(space, [message]))[0]!, ...(refusal ? { agentRefusal: refusal } : {}) };
  }

  private async memberOf(identity: BindIdentity): Promise<Member | undefined> {
    // Dev auth keeps no identities: the token names the member (auth.ts DevAuthDriver).
    return (await this.k.store.getMemberByIdentity(identity.iss, identity.sub))
      ?? (identity.iss === DEV_ISSUER ? this.k.store.getMember(identity.sub) : undefined);
  }

  private async admit(identity: BindIdentity): Promise<Member> {
    // Their name if the sign-in gave one. Never their email or a part of it: this is shown to the world.
    const visitor: Member = { id: this.k.ulid(), displayName: identity.name?.trim().slice(0, 128) || 'Visitor', role: 'member', kind: 'human', guest: true, visitor: true };
    await this.k.store.putMember(visitor);
    await this.k.store.putIdentity(identity.iss, identity.sub, visitor.id);
    return visitor;
  }

  private async readable(spaceId: string): Promise<Space> {
    const space = await this.k.store.getSpace(spaceId);
    enforce(canReadPublicly(space));
    this.limit(`read:${spaceId}`, publicLimits.readsPerMinute, 'This space is busy. Try again in a minute.');
    return space!;
  }

  private limit(key: string, max: number, message: string): void {
    const now = Date.now();
    const window = this.windows.get(key);
    if (window && now - window.start < WINDOW_MS) {
      if (window.count >= max) {
        const error = new HarborError('rate_limited', message);
        error.retryAfter = Math.ceil((window.start + WINDOW_MS - now) / 1000);
        throw error;
      }
      window.count += 1;
      return;
    }
    if (this.windows.size >= WINDOWS_MAX) for (const [k, w] of this.windows) if (now - w.start >= WINDOW_MS) this.windows.delete(k);
    this.windows.set(key, { start: now, count: 1 });
  }

  private async about(space: Space): Promise<PublicSpace> {
    const access = publicAccessOf(space);
    const agent = access.agents ? await this.k.store.getMember(space.agentId!) : undefined;
    return { id: space.id, name: space.name, orgName: this.k.org.name, access, ...(agent ? { agentName: agent.displayName } : {}) };
  }

  /** Messages as the public sees them. */
  private async shown(space: Space, messages: Message[]): Promise<PublicMessage[]> {
    const authors = new Map<string, Member | undefined>();
    for (const m of messages) if (!authors.has(m.author.memberId)) authors.set(m.author.memberId, await this.k.store.getMember(m.author.memberId));
    const reactions = new Map<string, Map<string, number>>();
    for (const r of await this.k.store.listReactionsForMessages(space.id, messages.map((m) => m.id))) {
      const counts = reactions.get(r.messageId) ?? new Map<string, number>();
      counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
      reactions.set(r.messageId, counts);
    }
    return messages.map((m) => {
      const card = cardOf(m);
      return {
        id: m.id,
        ...(m.threadRoot ? { threadRoot: m.threadRoot } : {}),
        author: authorOf(space.id, m, authors.get(m.author.memberId)),
        body: m.deletedAt || card ? '' : withoutMentions(publicFileLinks(space.id, m.body)),
        postedAt: m.postedAt,
        offset: m.offset,
        replyCount: m.replyCount,
        reactions: [...(reactions.get(m.id) ?? [])].map(([emoji, count]) => ({ emoji, count })),
        ...(m.editedAt ? { edited: true as const } : {}),
        ...(m.deletedAt ? { deleted: true as const } : {}),
        ...(card && !m.deletedAt ? { card } : {}),
      };
    });
  }
}

/** The newest PAGE of rows fetched one over, oldest first. */
function page(rows: Message[]): { rows: Message[]; hasMore: boolean } {
  return rows.length > PAGE ? { rows: rows.slice(1), hasMore: true } : { rows, hasMore: false };
}

function cardOf(m: Message): PublicMessage['card'] {
  if (m.approval) return 'approval';
  if (m.calendarEntry) return 'event';
  if (m.task) return 'task';
  if (m.chartProposal) return 'org chart';
  if (m.browserLogin) return 'browser';
  return undefined;
}

function authorOf(spaceId: string, m: Message, member: Member | undefined): PublicAuthor {
  // A message from Slack is on record as its importer's or its mirror's: the sender's name is the author, without that member's picture.
  if (m.author.slack) return { name: m.author.slack.name, kind: 'human' };
  const picture = AVATAR.exec(member?.avatarUrl ?? '')?.[1];
  return {
    name: member?.displayName ?? 'Someone',
    kind: member?.kind ?? 'human',
    ...(picture ? { avatar: `/v1/public/spaces/${spaceId}/images/${picture}` } : {}),
    ...(member?.visitor ? { visitor: true as const } : {}),
  };
}

/** This space's file links, as paths on the public face; the members' ones need a sign-in. */
function publicFileLinks(spaceId: string, body: string): string {
  return body.replace(new RegExp(`https?://[^/\\s()]+/s/${spaceId}/b/([0-9a-f]{64})`, 'g'), `/v1/public/spaces/${spaceId}/blobs/$1`);
}
