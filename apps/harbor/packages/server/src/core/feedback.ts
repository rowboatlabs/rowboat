import { CONNECTION_KIND, FEEDBACK_CONNECTION, mentionsAsText, type Member } from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { canSendFeedback, enforce } from '../policy.js';
import type { Feed } from './feed.js';
import type { ActorCtx, Kernel } from './kernel.js';
import type { Spaces } from './spaces.js';

// /feedback (2026-12-22, Arjun: "anybody putting any feedback using /feedback
// comes to a channel"): what a person in any org writes to the people who run
// the deployment lands in one space of one org, the one HARBOR_FEEDBACK_SPACE
// names. This is the one thing that crosses the org boundary, so it is two
// halves that share no store: `send` in the writer's org checks the writer and
// hands over words and names; `receive` in the other org posts them as its own
// member. No id, membership or read access crosses with them.

/** What leaves the writer's org: their words, their name and their org's, and nothing else. */
export interface FeedbackNote {
  body: string;
  from: string;
  org: { name: string; address: string };
}

/** Takes a note to the feedback space, wherever it is (deployment.ts). */
export type FeedbackSink = (note: FeedbackNote) => Promise<void>;

const FEEDBACK_NAME = 'Rowboat feedback';
/** Per person: the space on the other side belongs to someone else, so a script can't flood it. */
export const feedbackLimits = { perHour: 10 };
const HOUR_MS = 3_600_000;

export class Feedback {
  private sink: FeedbackSink | undefined;
  private readonly sent = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly k: Kernel,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
  ) {}

  attach(sink: FeedbackSink): void {
    this.sink = sink;
  }

  /** The writer's half. Writes nothing in their org, so a read-only org can still say what is wrong. */
  async send(ctx: ActorCtx, body: string): Promise<void> {
    await this.k.requireOrgMember(ctx);
    const member = await this.k.store.getMember(ctx.memberId);
    enforce(canSendFeedback(member, ctx));
    if (!this.sink) throw new HarborError('invalid_request', 'this server does not take feedback');
    this.count(ctx.memberId);
    try {
      await this.sink({ body, from: member!.displayName, org: { name: this.k.org.name, address: this.k.org.address } });
    } catch (err) {
      // The reason is the other org's business (an archived space, a limit): the writer hears only that it did not land.
      console.error('[harbor] feedback was not delivered:', err);
      throw new HarborError('internal', 'your feedback could not be delivered, try again later');
    }
  }

  /**
   * The feedback org's half: a new root in the space, from a member that is
   * a connection (it only posts there; no one mentions, messages or keys it),
   * made on the first note. For people only: the words come from outside the
   * org, so they never start an agent's turn by themselves.
   */
  async receive(spaceId: string, note: FeedbackNote): Promise<void> {
    const author = await this.author(spaceId);
    await this.feed.postMessage({ memberId: author.id, agent: true }, spaceId, { body: feedbackBody(note), actingMode: 'direct', peopleOnly: true });
  }

  private async author(spaceId: string): Promise<Member> {
    return this.k.locked(spaceId, async () => {
      const member = (await this.k.store.listAllMembers()).find((m) => m.agentConnection === FEEDBACK_CONNECTION)
        ?? await this.spaces.createAgent({ displayName: FEEDBACK_NAME, agentKind: CONNECTION_KIND, agentConnection: FEEDBACK_CONNECTION });
      if (!(await this.k.store.getMembership(spaceId, member.id))) {
        await this.k.addMembershipLocked(spaceId, member.id, this.k.now(), { memberId: member.id, actingMode: 'direct' });
      }
      return member;
    });
  }

  private count(memberId: string): void {
    const now = Date.parse(this.k.now());
    const window = this.sent.get(memberId);
    if (!window || now - window.start >= HOUR_MS) {
      if (this.sent.size > 10_000) this.sent.clear();
      this.sent.set(memberId, { start: now, count: 1 });
      return;
    }
    if (window.count >= feedbackLimits.perHour) {
      const error = new HarborError('rate_limited', 'that is a lot of feedback at once, try again in an hour');
      error.retryAfter = Math.max(1, Math.ceil((window.start + HOUR_MS - now) / 1000));
      throw error;
    }
    window.count += 1;
  }
}

/** A name as plain text in Markdown, on one line. */
const plain = (name: string): string => name.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>~|#]/g, '\\$&');

/**
 * Who and where, then their words quoted. Mentions become plain text: the
 * writer's member ids mean nothing here, and `[@here](#here)` would page the
 * whole space. Splitting every `](#` that is left means no token can form,
 * however the text was nested or fenced.
 */
export function feedbackBody(note: FeedbackNote): string {
  const words = mentionsAsText(note.body.trim(), new Map());
  const quoted = words.split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join('\n');
  return `**${plain(note.from)}** from ${plain(note.org.name)} (${note.org.address})\n\n${quoted}`.replaceAll('](#', '] (#');
}
