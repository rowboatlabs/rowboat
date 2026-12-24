import { z } from 'zod';
import { MemberId, SpaceId } from './ids.js';

// Slack channels (spec §8 Slack channels, 2026-12-10, "external slack
// channel" in rowboat): Rowboat's own Slack app, not a space connection.
// A person connects their own Slack identity; an org admin installs the app
// in the org's Slack workspace and mirrors a channel to a shared space; what
// is said on either side appears on the other, threads matched.

/** The mirror's member's connection (core.ts CONNECTION_KIND is its kind): a channel's posts by people with no connected identity are its. */
export const SLACK_CONNECTION = 'slack';

/** A Slack id: a team (`T…`), user (`U…`/`W…`), channel (`C…`/`G…`) or enterprise (`E…`). */
export const SlackId = z.string().regex(/^[A-Z0-9]{2,32}$/, 'expected a Slack id');
export type SlackId = z.infer<typeof SlackId>;

/** A Slack workspace as people know it: its id, its name, and its domain (`acme.slack.com`), which is how the Slack import names it. */
export const SlackWorkspace = z.object({
  id: SlackId,
  name: z.string().max(200),
  domain: z.string().max(200),
});
export type SlackWorkspace = z.infer<typeof SlackWorkspace>;

/**
 * `active`: works. `broken`: Slack revoked or expired the token, or the app
 * was uninstalled; connecting or installing again repairs it.
 */
export const SlackLinkStatus = z.enum(['active', 'broken']);
export type SlackLinkStatus = z.infer<typeof SlackLinkStatus>;

/**
 * A member's connected Slack identity in one Slack workspace: theirs to
 * connect and disconnect, and the account their messages in a mirrored space
 * are posted from. The token never leaves Harbor.
 */
export const SlackIdentity = z.object({
  workspace: SlackWorkspace,
  userId: SlackId,
  name: z.string().max(200),
  image: z.string().url().optional(),
  status: SlackLinkStatus,
  connectedAt: z.iso.datetime(),
});
export type SlackIdentity = z.infer<typeof SlackIdentity>;

/** The app installed in one of the org's Slack workspaces, by an org admin. Its bot reads and posts in the channels it is in. */
export const SlackInstall = z.object({
  workspace: SlackWorkspace,
  status: SlackLinkStatus,
  installedBy: MemberId,
  installedAt: z.iso.datetime(),
});
export type SlackInstall = z.infer<typeof SlackInstall>;

/** A channel an admin can mirror: `member` = the app's bot is in it (a private or shared channel needs it invited first). */
export const SlackChannel = z.object({
  id: SlackId,
  name: z.string().max(200),
  private: z.boolean(),
  /** Shared with another company (Slack Connect). */
  shared: z.boolean(),
  member: z.boolean(),
});
export type SlackChannel = z.infer<typeof SlackChannel>;

/** `active`: mirroring. `failed`: the bot lost the channel or the install broke; `problem` says which. */
export const SlackMirrorStatus = z.enum(['active', 'failed']);
export type SlackMirrorStatus = z.infer<typeof SlackMirrorStatus>;

/** A shared space mirroring one Slack channel, both ways. One space mirrors one channel, and a channel is mirrored to one space. */
export const SlackMirror = z.object({
  spaceId: SpaceId,
  workspace: SlackWorkspace,
  channel: z.object({ id: SlackId, name: z.string().max(200), shared: z.boolean() }),
  /** The member that posts what people with no connected identity say in the channel: an agent of kind `connection`, in this space only. */
  memberId: MemberId,
  status: SlackMirrorStatus,
  problem: z.string().max(500).optional(),
  createdBy: MemberId,
  createdAt: z.iso.datetime(),
});
export type SlackMirror = z.infer<typeof SlackMirror>;

/** What `getSlack` answers: whether this server has the app, the caller's identities, and the org's installs. */
export const SlackStatus = z.object({
  available: z.boolean(),
  identities: z.array(SlackIdentity),
  installs: z.array(SlackInstall),
});
export type SlackStatus = z.infer<typeof SlackStatus>;

/**
 * Where a message in a mirrored space lives in Slack (2026-12-10, Ramnique:
 * "attribute messages that are copied here to their original Slack
 * counterparts with the links and all ... both for the incoming messages and
 * for the messages we sent out"). `in`: it came from Slack. `out`: it was
 * posted here and sent to Slack, so it appears once Slack accepts it. Folded
 * onto every read of the message; `permalink` opens it in Slack.
 */
export const SlackSource = z.object({
  direction: z.enum(['in', 'out']),
  workspace: z.object({ id: SlackId, domain: z.string().max(200) }),
  channelId: SlackId,
  /** Slack's id for the message. */
  ts: z.string().max(32),
  /** The Slack thread it is in, when it is a reply there. */
  threadTs: z.string().max(32).optional(),
  permalink: z.string().url().optional(),
});
export type SlackSource = z.infer<typeof SlackSource>;

/** A message's address in Slack, built as Slack builds it, so no call is needed to link to it. */
export function slackPermalink(domain: string, channelId: string, ts: string, threadTs?: string): string | undefined {
  if (!domain) return undefined;
  const base = `https://${domain}/archives/${channelId}/p${ts.replace('.', '')}`;
  return threadTs && threadTs !== ts ? `${base}?thread_ts=${threadTs}&cid=${channelId}` : base;
}
