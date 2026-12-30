import type { spaces } from '@x/shared'
import { TextButton } from '@/components/kit/button'
import { SlackIcon } from '@/components/onboarding/provider-icons'
import { openSlackPage } from '@/lib/spaces-slack'

// A mirrored message's Slack counterpart (harbor spec §8 Slack channels,
// 2026-12-10, Ramnique: "attribute messages that are copied here to their
// original Slack counterparts with the links and all ... both for the
// incoming messages and for the messages we sent out"). A tiny Slack mark by
// the time, quiet like the time itself; it opens the message in Slack where
// there is an address. The row's menus carry "Open in Slack" too.

function slackSourceLabel(source: Pick<spaces.SlackSource, 'direction'>): string {
    return source.direction === 'in' ? 'From Slack' : 'Sent to Slack'
}

export function SlackSourceMark({ source, link }: { source: spaces.SlackSource; link: string | undefined }) {
    const label = slackSourceLabel(source)
    if (!link) {
        return <span role="img" aria-label={label} title={label} className="inline-flex self-center"><SlackIcon className="size-3" /></span>
    }
    return (
        <TextButton variant="muted" aria-label={`${label}. Open in Slack`} tooltip={`${label} · Open in Slack`} onClick={() => openSlackPage(link)} className="inline-flex self-center">
            <SlackIcon className="size-3" />
        </TextButton>
    )
}
