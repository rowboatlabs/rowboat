import type { spaces } from '@x/shared'
import { slackPermalink } from '@x/shared/dist/spaces.js'

// What the Slack screens decide without asking Harbor (harbor spec §8 Slack
// channels, 2026-12-10), kept apart so the profile section, the org's Slack
// dialog and a space's Slack channel panel say the same things.

/**
 * Whether an admin can mirror a channel now. The app's bot reads and posts
 * only in channels it is in: Harbor joins a public one itself, and a private
 * or shared one needs the bot invited from Slack first.
 */
export function canMirror(channel: Pick<spaces.SlackChannel, 'member' | 'private' | 'shared'>): boolean {
    return channel.member || (!channel.private && !channel.shared)
}

/** Only an https picture is drawn: the address is Slack's, and the web app's policy loads images from https alone. */
export function slackImage(url: string | undefined): string | undefined {
    return url?.startsWith('https://') ? url : undefined
}

/** A link's state in a word: `broken` means Slack revoked or expired it, or the app was removed there. */
export function slackLinkLabel(status: spaces.SlackLinkStatus): string {
    return status === 'active' ? 'Connected' : 'Disconnected by Slack'
}

/**
 * What a sign-in can change, to tell when one finished: the workspaces and
 * their states. Slack sends the browser back to Harbor, not to the app, so a
 * change here on a later read is how the app learns it went through.
 */
export function slackSignature(links: readonly { workspace: { id: string }; status: string }[]): string {
    return links.map((l) => `${l.workspace.id}:${l.status}`).sort().join('|')
}

/**
 * Hand the person to a page on Slack (its sign-in, a message): the system
 * browser on the desktop (main routes window.open there), a new tab on the web.
 */
export function openSlackPage(url: string): void {
    window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * Where a mirrored message is in Slack (harbor spec §8 Slack channels,
 * 2026-12-10): the permalink Harbor sent, else the address Slack's own form
 * builds from the workspace's domain. Only an https address is opened.
 */
export function slackMessageLink(source: spaces.SlackSource | undefined): string | undefined {
    if (!source) return undefined
    const link = source.permalink ?? slackPermalink(source.workspace.domain, source.channelId, source.ts, source.threadTs)
    return link?.startsWith('https://') ? link : undefined
}
