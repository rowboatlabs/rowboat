import { SlackIcon } from '@/components/onboarding/provider-icons'
import { useSlackMirror } from '@/hooks/use-slack'

// Where you type in a mirrored space (harbor spec §8 Slack channels,
// 2026-12-10): "posting in a mirrored space is posting in the channel, and
// the space says so where you type". One quiet line above the box, drawn by
// the composer from the space it sits in, so the stream, a thread and a task
// all say it. Nothing is drawn until the space's mirror has been read.

export function SlackMirrorLine({ orgId, spaceId }: { orgId: string | undefined; spaceId: string | undefined }) {
    const mirror = useSlackMirror(orgId, spaceId)?.mirror
    if (!mirror) return null
    return (
        <div className="shrink-0 px-[16px] pt-2">
            <p role="note" className="flex min-w-0 items-center gap-1.5 px-1 text-sm leading-5 text-muted-foreground">
                <SlackIcon className="size-3.5 shrink-0" />
                <span className="truncate">
                    Messages here also go to <span className="font-medium text-foreground">#{mirror.channel.name}</span> in Slack
                    {mirror.channel.shared ? ', shared with another company' : ''}
                </span>
            </p>
        </div>
    )
}
