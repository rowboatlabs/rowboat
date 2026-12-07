import { X } from 'lucide-react'
import { AgentOptionsCaret } from '@/components/spaces/agent-chip'

// Who a thread reply goes to (Harbor spec §8, 2026-10-27): a reply that
// mentions nobody continues the conversation with the agent the person last
// invoked in the thread. The line says so above the composer, and its × sends
// the next reply to the people only. Hidden while the draft mentions anyone,
// since a mention decides who it goes to. Since 2026-12-02 the stream's own
// composer shows it too ("To"), where a person alone with the space's agent
// is answered by it. Since 2026-12-05 the composer draws it, and a caret
// beside the agent's name opens its options for this message (agent-chip.tsx).

export function FollowUpLine({ agentId, agentName, peopleOnly, onPeopleOnly, verb = 'Replying to' }: {
    agentId: string
    agentName: string
    verb?: string
    peopleOnly: boolean
    onPeopleOnly: (peopleOnly: boolean) => void
}) {
    return (
        <div className="shrink-0 px-[16px] pt-2">
            <div role="status" className="flex items-center gap-1.5 px-1 text-sm leading-5 text-muted-foreground">
                {peopleOnly ? (
                    <>
                        <span className="text-sm">To people only</span>
                        <span aria-hidden className="text-sm text-muted-foreground/60">·</span>
                        <button
                            type="button"
                            onClick={() => onPeopleOnly(false)}
                            className="text-sm text-foreground hover:underline"
                        >
                            Include {agentName}
                        </button>
                    </>
                ) : (
                    <>
                        <span className="text-sm">
                            {verb} <span className="font-medium text-foreground">{agentName}</span>
                        </span>
                        <AgentOptionsCaret agentId={agentId} className="relative flex items-center rounded-xs p-0.5 hover:bg-accent hover:text-foreground data-[changed]:text-foreground" />
                        <button
                            type="button"
                            onClick={() => onPeopleOnly(true)}
                            aria-label={`Send to people only, not ${agentName}`}
                            title="Send to people only"
                            className="rounded-xs p-0.5 hover:bg-accent hover:text-foreground"
                        >
                            <X className="size-3" />
                        </button>
                    </>
                )}
            </div>
        </div>
    )
}
