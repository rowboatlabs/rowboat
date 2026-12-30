import { readSlackState, signSlackRequest, signSlackState, SlackApiError, verifySlackRequest, type SlackApi, type SlackChannelInfo, type SlackOAuthResult, type SlackPerson, type SlackPost, type SlackState, type SlackUpload, type SlackWho } from '../src/slack/api.js';

// Slack as Harbor sees it (spec §8 Slack channels, 2026-12-10): workspaces,
// people, channels and the posts made in them, the OAuth codes a test hands
// out, and the tokens each grants. Signs events as Slack signs them.

export const SIGNING_SECRET = 'test-signing-secret';
const CLIENT_SECRET = 'test-client-secret';

interface Grant {
  teamId: string;
  userId: string;
  bot: boolean;
}

export class FakeSlack implements SlackApi {
  readonly teams = new Map<string, { name: string; domain: string; botUserId: string }>();
  readonly people = new Map<string, SlackPerson>();
  readonly channelsByTeam = new Map<string, SlackChannelInfo[]>();
  readonly tokens = new Map<string, Grant>();
  readonly codes = new Map<string, SlackOAuthResult>();
  readonly posts: Array<SlackPost & { token: string; as: Grant; ts: string }> = [];
  readonly revoked: string[] = [];
  readonly joined: string[] = [];
  /** The next posts fail with these Slack errors, in order. */
  failPosts: string[] = [];
  /** Files uploaded, each with the message Slack shared them in. */
  readonly uploads: Array<SlackUpload & { token: string; as: Grant; ts: string; fileIds: string[] }> = [];
  /** The next uploads fail with these Slack errors, in order. */
  failUploads: string[] = [];
  /** Slack has not shared a file yet when asked where (its message is then known only from its echo). */
  shareLate = false;
  private readonly shares = new Map<string, { channel: string; ts: string; threadTs?: string }>();
  /** Called with each upload's message, as Slack echoes it back. */
  onUpload: ((upload: SlackUpload & { as: Grant; ts: string; fileIds: string[] }) => void) | undefined;
  /** Called with each post, as Slack echoes it back as an event. */
  onPost: ((post: SlackPost & { as: Grant; ts: string }) => void) | undefined;
  private clock = 1_700_000_000;
  private seq = 0;

  addWorkspace(teamId: string, name: string, domain: string): void {
    this.teams.set(teamId, { name, domain, botUserId: `UBOT${teamId}` });
    this.channelsByTeam.set(teamId, []);
  }

  addChannel(teamId: string, channel: SlackChannelInfo): void {
    this.channelsByTeam.get(teamId)!.push(channel);
  }

  addPerson(teamId: string, userId: string, person: SlackPerson): void {
    this.people.set(`${teamId}/${userId}`, person);
  }

  /** A code Slack would hand back after an install (bot + the admin's identity) or a person's sign-in. */
  code(teamId: string, userId: string, opts: { bot: boolean }): string {
    const code = `code_${++this.seq}`;
    const team = this.teams.get(teamId)!;
    const userToken = `xoxp-${teamId}-${userId}-${this.seq}`;
    this.tokens.set(userToken, { teamId, userId, bot: false });
    let bot: SlackOAuthResult['bot'];
    if (opts.bot) {
      const botToken = `xoxb-${teamId}-${this.seq}`;
      this.tokens.set(botToken, { teamId, userId: team.botUserId, bot: true });
      bot = { token: botToken, userId: team.botUserId };
    }
    this.codes.set(code, { team: { id: teamId, name: team.name }, ...(bot ? { bot } : {}), user: { id: userId, token: userToken } });
    return code;
  }

  nextTs(): string {
    return `${++this.clock}.${String(++this.seq).padStart(6, '0')}`;
  }

  private grant(token: string): Grant {
    const grant = this.tokens.get(token);
    if (!grant) throw new SlackApiError('invalid_auth');
    return grant;
  }

  authorizeUrl(input: { state: string; redirectUri: string; botScopes: readonly string[]; userScopes: readonly string[] }): string {
    const url = new URL('https://slack.test/oauth/v2/authorize');
    url.searchParams.set('state', input.state);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('scope', input.botScopes.join(','));
    url.searchParams.set('user_scope', input.userScopes.join(','));
    return url.toString();
  }
  async exchange(code: string): Promise<SlackOAuthResult> {
    const result = this.codes.get(code);
    if (!result) throw new SlackApiError('invalid_code');
    this.codes.delete(code);
    return result;
  }
  async who(token: string): Promise<SlackWho> {
    const grant = this.grant(token);
    const team = this.teams.get(grant.teamId)!;
    return { teamId: grant.teamId, teamName: team.name, domain: team.domain, userId: grant.userId };
  }
  async ownProfile(token: string): Promise<SlackPerson> {
    const grant = this.grant(token);
    return this.people.get(`${grant.teamId}/${grant.userId}`) ?? { name: grant.userId, bot: false };
  }
  async user(token: string, userId: string): Promise<SlackPerson> {
    const grant = this.grant(token);
    const person = this.people.get(`${grant.teamId}/${userId}`);
    if (!person) throw new SlackApiError('user_not_found');
    return person;
  }
  async channels(token: string): Promise<SlackChannelInfo[]> {
    const grant = this.grant(token);
    return (this.channelsByTeam.get(grant.teamId) ?? []).filter((c) => !c.private || c.member);
  }
  async channel(token: string, channelId: string): Promise<SlackChannelInfo> {
    const grant = this.grant(token);
    const channel = this.channelsByTeam.get(grant.teamId)?.find((c) => c.id === channelId);
    if (!channel || (channel.private && !channel.member)) throw new SlackApiError('channel_not_found');
    return { ...channel };
  }
  async join(token: string, channelId: string): Promise<void> {
    const grant = this.grant(token);
    const channel = this.channelsByTeam.get(grant.teamId)?.find((c) => c.id === channelId);
    if (!channel) throw new SlackApiError('channel_not_found');
    channel.member = true;
    this.joined.push(channelId);
  }
  async post(token: string, post: SlackPost): Promise<{ ts: string }> {
    const grant = this.grant(token);
    const failure = this.failPosts.shift();
    if (failure) throw new SlackApiError(failure, failure === 'ratelimited' ? 10 : undefined);
    const ts = this.nextTs();
    this.posts.push({ ...post, token, as: grant, ts });
    this.onPost?.({ ...post, as: grant, ts });
    return { ts };
  }
  async upload(token: string, upload: SlackUpload): Promise<{ fileIds: string[] }> {
    const grant = this.grant(token);
    const failure = this.failUploads.shift();
    if (failure) throw new SlackApiError(failure);
    const ts = this.nextTs();
    const fileIds = upload.files.map(() => `F${++this.seq}`);
    for (const id of fileIds) this.shares.set(id, { channel: upload.channel, ts, ...(upload.threadTs ? { threadTs: upload.threadTs } : {}) });
    const made = { ...upload, token, as: grant, ts, fileIds };
    this.uploads.push(made);
    this.onUpload?.(made);
    return { fileIds };
  }
  async fileShare(token: string, fileId: string, channel: string): Promise<{ ts: string; threadTs?: string } | undefined> {
    this.grant(token);
    if (this.shareLate) return undefined;
    const share = this.shares.get(fileId);
    return share && share.channel === channel ? { ts: share.ts, ...(share.threadTs ? { threadTs: share.threadTs } : {}) } : undefined;
  }
  async revoke(token: string): Promise<void> {
    this.revoked.push(token);
    this.tokens.delete(token);
  }
  verify(request: { timestamp: string | undefined; signature: string | undefined; body: string }): boolean {
    return verifySlackRequest(SIGNING_SECRET, request);
  }
  signState(state: SlackState): string {
    return signSlackState(CLIENT_SECRET, state);
  }
  readState(state: string): SlackState | undefined {
    return readSlackState(CLIENT_SECRET, state);
  }
}

/** Slack's POST to the events address, signed as Slack signs it. */
export async function sendSlackEvent(url: string, body: Record<string, unknown>, opts: { secret?: string; timestamp?: string } = {}): Promise<{ status: number; body: any }> {
  const raw = JSON.stringify(body);
  const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const res = await fetch(`${url}/v1/slack/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signSlackRequest(opts.secret ?? SIGNING_SECRET, timestamp, raw) },
    body: raw,
  });
  return { status: res.status, body: await res.json().catch(() => undefined) };
}
