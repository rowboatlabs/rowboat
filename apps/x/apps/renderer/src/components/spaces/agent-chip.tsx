import { useContext, useMemo, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { ModelSelector, type ReasoningEffortLevel } from '@/components/model-selector'
import { useMemberNames, useSpaceProfiles } from '@/components/spaces/member-text'
import { useSpaceRefs } from '@/components/spaces/space-nav'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { Button, IconButton, Pressable, TextButton } from '@/components/kit/button'
import { AgentPicksContext, type AgentPicks } from '@/components/spaces/agent-picks'
import { useAgentCapabilities, useAgentOptionDefaults } from '@/hooks/use-space-invocations'

// An agent's options on its own chip (2026-12-05, "steering with claude on
// replicas" in Main; replaces the strip under the box, which wrapped badly
// with three agents). The options a connector declares (Harbor spec §8
// Invocation options) open from a caret beside the agent's mention, or beside
// its name on the line above the box when the message reaches it without one
// (follow-up-line.tsx). Unopened, the caret says nothing: Ramnique picked the
// quietest of the mocks. A dot marks picks made for this message.
//
// What the message does is Harbor's to decide (spec §8, amended 2026-12-05):
// it steers a working turn unless it picks something that turn doesn't
// already have, which runs as a turn of its own. A message with no picks
// runs on the thread's last settings, else the owner's defaults, so picks
// belong to one message and the popover shows those usual settings until
// one is changed.

type Values = Record<string, string | boolean>

/** The values that still fit what the connector declares (Harbor's applicableDefaults). */
function fitting(options: readonly spaces.InvocationOption[], values: Values): Values {
    const out: Values = {}
    for (const option of options) {
        const value = values[option.key]
        if (value === undefined) continue
        if (option.type === 'toggle' ? typeof value === 'boolean' : typeof value === 'string' && option.choices.some((c) => c.id === value)) out[option.key] = value
    }
    return out
}

/** An agent the composer offers options for: an agent member (not a connection's) whose connector declares some. */
function useOffer(agentId: string) {
    const refs = useSpaceRefs()
    const { byId } = useSpaceProfiles()
    const member = byId.get(agentId)
    const agent = member?.kind === 'agent' && !isConnectionMember(member)
    const ids = useMemo(() => (agent ? [agentId] : []), [agent, agentId])
    const caps = useAgentCapabilities(refs?.orgId, ids).get(agentId)
    const defaults = useAgentOptionDefaults(refs?.orgId, ids).get(agentId)
    return caps && caps.options.length > 0 ? { options: caps.options, defaults: defaults ?? {} } : null
}

interface CaretProps {
    agentId: string
    /** On the line above the box, a small icon button; else the right half of the mention's pill in the composer. */
    inline?: boolean
    /** Where focus goes once the options close (the editor, for a caret inside it); else back to the caret. */
    onDone?: () => void
}

/** The caret beside an agent's name, opening its options. Nothing outside a composer, or for a member that offers none. */
export function AgentOptionsCaret(props: CaretProps) {
    const picks = useContext(AgentPicksContext)
    return picks ? <Caret {...props} picks={picks} /> : null
}

function Caret({ agentId, inline = false, onDone, picks }: CaretProps & { picks: AgentPicks }) {
    const offer = useOffer(agentId)
    const names = useMemberNames()
    const [open, setOpen] = useState(false)
    if (!offer) return null
    const name = names.get(agentId) ?? 'Agent'
    const picked = picks.values[agentId] ?? {}
    const changed = Object.keys(picked).length > 0
    const usual = { ...fitting(offer.options, offer.defaults), ...fitting(offer.options, picks.lastUsed(agentId)) }
    const summary = changed
        ? `${name}: ${offer.options.filter((o) => picked[o.key] !== undefined).map((o) => describe(o, picked[o.key]!)).join(' · ')}`
        : `${name}'s options`
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                {inline ? (
                    <IconButton label={`${name}'s options`} size="xs" tooltip={summary} data-changed={changed || undefined}>
                        {changed && <span className="composer-mention-dot pointer-events-none" aria-hidden />}
                        <ChevronDown className="pointer-events-none size-3" aria-hidden />
                    </IconButton>
                ) : (
                    // Exception (kit/button): the right half of the agent's mention pill, drawn in the composer's text.
                    <Pressable className="composer-mention-caret" aria-label={`${name}'s options`} title={summary} data-changed={changed || undefined}>
                        {changed && <span className="composer-mention-dot pointer-events-none" aria-hidden />}
                        <ChevronDown className="pointer-events-none size-3" aria-hidden />
                    </Pressable>
                )}
            </PopoverTrigger>
            <PopoverContent
                align="start"
                className="w-80 p-3"
                onOpenAutoFocus={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => {
                    if (!onDone) return
                    e.preventDefault()
                    onDone()
                }}
            >
                <AgentOptionsPanel agentId={agentId} name={name} options={offer.options} usual={usual} picked={picked} picks={picks} />
            </PopoverContent>
        </Popover>
    )
}

function describe(option: spaces.InvocationOption, value: string | boolean): string {
    if (option.type === 'toggle') return `${option.label} ${value ? 'on' : 'off'}`
    return option.choices.find((c) => c.id === value)?.label ?? String(value)
}

function AgentOptionsPanel({ agentId, name, options, usual, picked, picks }: {
    agentId: string
    name: string
    options: readonly spaces.InvocationOption[]
    usual: Values
    picked: Values
    picks: AgentPicks
}) {
    // A pick equal to the usual setting is no pick: Harbor fills it anyway, and the turn running on it keeps steering.
    const setMany = (changes: Record<string, string | boolean | undefined>) => {
        const forAgent = { ...picked }
        for (const [key, value] of Object.entries(changes)) {
            const fallback = usual[key] ?? (typeof value === 'boolean' ? false : '')
            if (value === undefined || value === '' || value === fallback) delete forAgent[key]
            else forAgent[key] = value
        }
        const next = { ...picks.values }
        if (Object.keys(forAgent).length > 0) next[agentId] = forAgent
        else delete next[agentId]
        picks.onChange(next)
    }
    const current = (key: string) => picked[key] ?? usual[key]
    // A list shows the pick, else names the usual choice on its default entry, as the strip did.
    const text = (key: string) => {
        const value = picked[key]
        return typeof value === 'string' ? value : undefined
    }
    const label = (option: spaces.InvocationOption & { type: 'select' }, id: unknown) => option.choices.find((c) => c.id === id)?.label
    const model = options.find((o): o is spaces.InvocationOption & { type: 'select' } => o.key === 'model' && o.type === 'select')
    const effort = options.find((o): o is spaces.InvocationOption & { type: 'select' } => o.key === 'effort' && o.type === 'select')
    const changed = Object.keys(picked).length > 0

    return (
        <div className="flex flex-col gap-3" data-agent-options={agentId}>
            <div className="flex flex-col gap-0.5">
                <div className="text-base font-semibold">{name}</div>
                <p className="text-sm leading-4 text-muted-foreground">
                    If it&apos;s working on something here, this message steers it. Change a setting to send it as a turn of its own.
                </p>
            </div>
            <div className="flex flex-col gap-1.5">
                {options.map((option) => {
                    if (model && option.key === 'effort') return null // rides the model picker
                    if (option.type === 'toggle') {
                        const on = current(option.key) === true
                        return (
                            <Button
                                key={option.key}
                                variant="ghost"
                                size="sm"
                                pill
                                aria-pressed={on}
                                onClick={() => setMany({ [option.key]: !on })}
                                className="w-fit"
                            >
                                {option.label}
                            </Button>
                        )
                    }
                    if (option.key === 'model' && model) {
                        const pickedModel = text('model')
                        const pickedEffort = effort ? text('effort') : undefined
                        const usualModel = label(model, usual.model)
                        return (
                            <span key="model" className="flex min-w-0" data-agent-option="model">
                                <ModelSelector
                                    value={pickedModel ? { provider: '', model: pickedModel, ...(pickedEffort ? { effort: pickedEffort as ReasoningEffortLevel } : {}) } : null}
                                    onChange={(next) => setMany({ model: next?.model, ...(effort ? { effort: next?.effort } : {}) })}
                                    staticOptions={model.choices.map((choice) => ({ id: choice.id, label: choice.label }))}
                                    defaultOption={{ label: usualModel ? `${usualModel} (usual)` : `${model.label}: default` }}
                                    searchPlaceholder="Search models…"
                                    triggerTitle={`${name} ${model.label}`}
                                    {...(effort ? { effortSelectable: true, effortLevels: [{ value: '', label: 'Default' }, ...effort.choices.map((c) => ({ value: c.id, label: c.label }))] } : {})}
                                />
                            </span>
                        )
                    }
                    const value = text(option.key)
                    return (
                        <span key={option.key} className="flex min-w-0" data-agent-option={option.key}>
                            <ModelSelector
                                value={value ? { provider: '', model: value } : null}
                                onChange={(next) => setMany({ [option.key]: next?.model })}
                                staticOptions={option.choices.map((choice) => ({ id: choice.id, label: choice.label }))}
                                defaultOption={{ label: `${option.label}: ${label(option, usual[option.key]) ?? 'default'}` }}
                                searchPlaceholder={`Search ${option.label.toLowerCase()}…`}
                                triggerTitle={`${name} ${option.label}`}
                            />
                        </span>
                    )
                })}
            </div>
            {changed && (
                <TextButton variant="muted" onClick={() => setMany(Object.fromEntries(Object.keys(picked).map((k) => [k, undefined])))} className="w-fit text-sm">
                    Back to the usual settings
                </TextButton>
            )}
        </div>
    )
}
