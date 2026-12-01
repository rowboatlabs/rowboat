import { useState } from 'react'
import { HuddleOrb } from '@/components/spaces/huddle-orb'
import type { HuddleCardContent, HuddleQuestion, HuddleRecap } from '@/lib/huddle-message'
import { cn } from '@/lib/utils'

// A huddle's own messages as cards (2026-12-01, the design canvas): the
// summary that starts its thread, and a question sent to the agent while it
// went on. The text stays underneath (lib/huddle-message.ts).

export function HuddleMessageCard({ card, memberNames, className }: { card: HuddleCardContent; memberNames: Map<string, string>; className?: string }) {
    return (
        <div className={cn('mt-2 max-w-[560px] rounded-[18px] bg-card px-5 py-4 text-foreground shadow-[inset_0_0_0_1px_var(--border)]', className)}>
            {card.kind === 'recap' ? <Recap recap={card.recap} memberNames={memberNames} /> : <Question question={card.question} memberNames={memberNames} />}
        </div>
    )
}

function Recap({ recap, memberNames }: { recap: HuddleRecap; memberNames: Map<string, string> }) {
    // The summary names the agent and nothing else; its orb takes the colour of the member by that name.
    const id = [...memberNames].find(([, name]) => name === recap.agentName)?.[0] ?? recap.agentName
    return (
        <>
            <div className="flex items-center gap-2">
                <HuddleOrb id={id} name={recap.agentName} live={false} className="-my-2 -ml-2.5 w-[60px] shrink-0" />
                <h3 className="min-w-0 break-words text-[17px] font-semibold leading-[22px] tracking-[-0.015em]">Huddle with {recap.agentName}</h3>
            </div>
            {recap.sections.length > 0 && (
                <dl className="mt-3 flex flex-col gap-2.5 text-sm leading-[21px]">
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
            <div className="flex items-center gap-1 text-[13px] leading-[18px] text-muted-foreground">
                <HuddleOrb id={question.agentId} name={name} live={false} className="-my-1.5 -ml-1.5 w-[30px] shrink-0" />
                Asked in a huddle · read-only
            </div>
            <p className="mt-2 whitespace-pre-line break-words text-[17px] font-medium leading-6 tracking-[-0.01em]">{question.question}</p>
            {question.said.length > 0 && (
                <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="-mb-2 mt-0.5 h-9 text-[13px] text-muted-foreground transition-colors hover:text-foreground">
                    {open ? 'Hide what was said' : 'Show what was said before it'}
                </button>
            )}
            {open && (
                <div className="mb-1 mt-1.5 flex flex-col gap-1.5 text-[13px] leading-[19px] text-muted-foreground">
                    {question.said.map((s, i) => (
                        <p key={i} className="break-words"><span className="mr-2 text-foreground">{s.who === 'me' ? 'You' : name}</span>{s.text}</p>
                    ))}
                </div>
            )}
        </>
    )
}
