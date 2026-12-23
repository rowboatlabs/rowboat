import { useMemo, useState } from 'react'
import { AudioLines } from 'lucide-react'
import { TextButton } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { HuddleOrb, OrbFace } from '@/components/spaces/huddle-orb'
import { huddleRecapAgents, type HuddleCardContent, type HuddleQuestion, type HuddleRecap } from '@/lib/huddle-message'
import { cn } from '@/lib/utils'

// A huddle's own messages as cards (2026-12-01, the design canvas): the
// summary that starts its thread, and a question sent to the agent while it
// went on. The text stays underneath (lib/huddle-message.ts).

export function HuddleMessageCard({ card, memberNames, className }: { card: HuddleCardContent; memberNames: Map<string, string>; className?: string }) {
    if (card.kind === 'started') return <p className={cn('flex items-center gap-1.5 text-base leading-[22px] text-muted-foreground', className)}><AudioLines className="size-4 shrink-0" />Huddle started</p>
    return (
        <div className={cn('mt-2 max-w-[560px] rounded-2xl bg-card px-5 py-4 text-foreground shadow-[inset_0_0_0_1px_var(--border)]', className)}>
            {card.kind === 'recap' ? <Recap recap={card.recap} memberNames={memberNames} /> : <Question question={card.question} memberNames={memberNames} />}
        </div>
    )
}

/** At most this many of a group's orbs; the title names them all (2026-12-20, Gagan). */
const MAX_ORBS = 3

function Recap({ recap, memberNames }: { recap: HuddleRecap; memberNames: Map<string, string> }) {
    const agents = useMemo(() => huddleRecapAgents(recap.agentName, memberNames), [recap.agentName, memberNames])
    return (
        <>
            <div className="flex items-center gap-2">
                {agents.length > 1 ? (
                    <span className="mr-1 flex shrink-0 -space-x-2.5" aria-hidden="true">
                        {agents.slice(0, MAX_ORBS).map((a) => <OrbFace key={a.id} id={a.id} name={a.name} className="size-9 bg-card ring-2 ring-card" />)}
                    </span>
                ) : <HuddleOrb id={agents[0]!.id} name={agents[0]!.name} live={false} className="-my-2 -ml-2.5 w-[60px] shrink-0" />}
                <SectionTitle as="h3" className="break-words">Huddle with {recap.agentName}</SectionTitle>
            </div>
            {recap.sections.length > 0 && (
                <dl className="mt-3 flex flex-col gap-2.5 text-base leading-[21px]">
                    {recap.sections.map((s) => (
                        <div key={s.label} className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3.5">
                            <dt className="text-muted-foreground">{s.label}</dt>
                            <dd className="flex flex-col gap-1">{s.lines.map((l, i) => <p key={i} className="break-words">{l}</p>)}</dd>
                        </div>
                    ))}
                </dl>
            )}
        </>
    )
}

function Question({ question, memberNames }: { question: HuddleQuestion; memberNames: Map<string, string> }) {
    const [open, setOpen] = useState(false)
    const name = memberNames.get(question.agentId) ?? 'The agent'
    return (
        <>
            <div className="flex items-center gap-1 text-sm leading-[18px] text-muted-foreground">
                <HuddleOrb id={question.agentId} name={name} live={false} className="-my-1.5 -ml-1.5 w-[30px] shrink-0" />
                Asked in a huddle · read-only
            </div>
            <p className="mt-2 whitespace-pre-line break-words text-lg font-medium leading-6 tracking-[-0.01em]">{question.question}</p>
            {question.said.length > 0 && (
                <TextButton variant="muted" onClick={() => setOpen(!open)} aria-expanded={open} className="mt-2 block text-sm">
                    {open ? 'Hide what was said' : 'Show what was said before it'}
                </TextButton>
            )}
            {open && (
                <div className="mb-1 mt-1.5 flex flex-col gap-1.5 text-sm leading-[19px] text-muted-foreground">
                    {question.said.map((s, i) => (
                        <p key={i} className="break-words"><span className="mr-2 text-foreground">{s.who === 'me' ? 'You' : name}</span>{s.text}</p>
                    ))}
                </div>
            )}
        </>
    )
}
