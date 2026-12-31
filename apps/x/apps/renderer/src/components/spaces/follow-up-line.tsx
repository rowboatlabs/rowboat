import { X } from 'lucide-react'
import { AgentOptionsCaret } from '@/components/spaces/agent-chip'
import { IconButton, TextButton } from '@/components/kit/button'
import { useI18n } from '@/i18n'

// Who a thread reply goes to (Harbor spec §8, 2026-10-27): a reply that
// mentions nobody continues the conversation with the agent the person last
// invoked in the thread. The line says so above the composer, and its × sends
// the next reply to the people only. Hidden while the draft mentions anyone,
// since a mention decides who it goes to. Since 2026-12-02 the stream's own
// composer shows it too ("To"), where a person alone with the space's agent
// is answered by it. Since 2026-12-05 the composer draws it, and a caret
// beside the agent's name opens its options for this message (agent-chip.tsx).

export function FollowUpLine({ agentId, agentName, peopleOnly, onPeopleOnly, verb }: {
    agentId: string
    agentName: string
    verb?: string
    peopleOnly: boolean
    onPeopleOnly: (peopleOnly: boolean) => void
}) {
    const { t } = useI18n()
    const resolvedVerb = verb === 'To' ? t('stream.toAgentPrefix').trim() : (verb ?? t('followUp.replyingTo'))
    return (
        <div className="shrink-0 px-[16px] pt-2">
            <div role="status" className="flex items-center gap-1.5 px-1 text-sm leading-5 text-muted-foreground">
                {peopleOnly ? (
                    <>
                        <span className="text-sm">{t('stream.toPeopleOnly')}</span>
                        <span aria-hidden className="text-sm text-ink-faint">·</span>
                        <TextButton
                            variant="link"
                            onClick={() => onPeopleOnly(false)}
                        >
                            {t('stream.includeAgent', { name: agentName })}
                        </TextButton>
                    </>
                ) : (
                    <>
                        <span className="text-sm">
                            {resolvedVerb} <span className="font-medium text-foreground">{agentName}</span>
                        </span>
                        <AgentOptionsCaret agentId={agentId} inline />
                        <IconButton
                            label={t('stream.sendToPeopleNot', { name: agentName })}
                            size="xs"
                            onClick={() => onPeopleOnly(true)}
                            tooltip={t('stream.sendToPeopleTooltip')}
                        >
                            <X />
                        </IconButton>
                    </>
                )}
            </div>
        </div>
    )
}
