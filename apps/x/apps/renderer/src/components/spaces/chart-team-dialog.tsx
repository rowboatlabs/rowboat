import { useMemo, useState } from 'react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Textarea } from '@/components/kit/textarea'
import {
    moveTeamToChannel, nameTeam, ownsChannel, renameTeam, setTeamChannel, setTeamPurpose, unnameTeam,
    type DraftChart, type DraftPosition, type DraftTeam, type Gesture, type SpaceFacts, type TeamChannel,
} from '@/lib/spaces-chart-draft'

// Naming a team on a position, and a team's settings (2026-12-02, Arjun: "a
// named team is a convenience, when a few positions are governed by a
// manager … a named team could default to a separate channel"). It replaced
// the New pod form: a position is made where it goes on the chart, and a
// team is a name put on one. The form asks the name, what it is for, and its
// channel: its own, autonomous (the default) or regular, open or private, or
// a channel it shares, a space this member is in or another team's. A team's
// settings rename it, move it to another channel, or take its name off. Its
// answer is one gesture on the draft, which the chart applies or Plan
// changes writes, as any other.

type Team = spaces.Team

type Choice = 'own' | 'regular' | 'share'

/** Several gestures as one: each on the draft the one before left, stopped by the first refusal. */
function chain(id: string | undefined, ...steps: Array<(draft: DraftChart) => Gesture>): (draft: DraftChart) => Gesture {
    return (draft) => {
        let current = draft
        let note: string | undefined
        for (const step of steps) {
            const result = step(current)
            if ('refused' in result) return result
            current = result.draft
            note ??= result.note
        }
        return { draft: current, ...(id ? { id } : {}), ...(note ? { note } : {}) }
    }
}

/** The channel picked in the list: `team:<id>` or `space:<id>`. */
function pickedChannel(pick: string): Exclude<TeamChannel, { kind: 'own' }> | undefined {
    if (pick.startsWith('team:')) return { kind: 'team', teamId: pick.slice('team:'.length) }
    if (pick.startsWith('space:')) return { kind: 'share', spaceId: pick.slice('space:'.length) }
    return undefined
}

export function TeamDialog({ draft, head, team, spaces: mine, facts, onClose, onSubmit }: {
    draft: DraftChart
    /** The position the team is named on, its head. */
    head: DraftPosition
    /** The team it heads already: its settings, in place of naming one. */
    team?: Team
    /** The spaces this member is in: a channel is shared only by its members (harbor core/chart.ts channelRef). */
    spaces: ReadonlyArray<Pick<spaces.Space, 'id' | 'name'> & { archived?: boolean }>
    facts: SpaceFacts
    onClose: () => void
    onSubmit: (gesture: (draft: DraftChart) => Gesture) => void
}) {
    const drafted = team as DraftTeam | undefined
    const own = drafted ? ownsChannel(drafted) : false
    const [name, setName] = useState(team?.name ?? '')
    const [purpose, setPurpose] = useState(team?.purpose ?? '')
    const [choice, setChoice] = useState<Choice | 'keep'>(team ? 'keep' : 'own')
    const [pick, setPick] = useState('')
    const [visibility, setVisibility] = useState<Team['visibility']>(team?.visibility ?? 'open')
    const [autonomous, setAutonomous] = useState(team?.autonomous ?? true)

    // The channels it can share: other teams' (by the space each points at) and the spaces this member is in.
    const shareable = useMemo(() => {
        const live = mine.filter((s) => !s.archived && s.id !== team?.spaceId)
        return {
            teams: draft.teams.filter((t) => t.id !== team?.id && t.spaceId !== team?.spaceId && !t.archived).sort((a, b) => a.name.localeCompare(b.name)),
            spaces: [...live].sort((a, b) => a.name.localeCompare(b.name)),
        }
    }, [mine, draft.teams, team])
    const channel = pickedChannel(pick)
    const sharing = choice === 'share'
    const problem = !name.trim() ? 'A team needs a name.' : sharing && !channel ? 'Pick the channel this team shares, or give it its own.' : null

    const submit = (): void => {
        if (problem) return
        if (!team) {
            const form: TeamChannel = sharing ? channel! : { kind: 'own', visibility, autonomous: choice !== 'regular' }
            onSubmit((d) => nameTeam(d, head.id, { name, ...(purpose.trim() ? { purpose } : {}), channel: form }, facts))
            return
        }
        const steps: Array<(d: DraftChart) => Gesture> = []
        if (name.trim() !== team.name) steps.push((d) => renameTeam(d, team.id, name))
        if (purpose.trim() !== (team.purpose ?? '')) steps.push((d) => setTeamPurpose(d, team.id, purpose))
        if (sharing && channel) steps.push((d) => moveTeamToChannel(d, team.id, channel, facts))
        if (own && (visibility !== team.visibility || autonomous !== team.autonomous)) steps.push((d) => setTeamChannel(d, team.id, { visibility, autonomous }))
        if (steps.length === 0) return onClose()
        onSubmit(chain(team.id, ...steps))
    }

    const radio = (value: Choice | 'keep', label: string, hint: string) => (
        <label className="flex items-start gap-2 text-base">
            <input type="radio" name="team-channel" className="mt-1" checked={choice === value} onChange={() => setChoice(value)} />
            <span>{label}<span className="block text-sm text-muted-foreground">{hint}</span></span>
        </label>
    )

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-lg">
                <DialogHeader className="shrink-0 border-b border-border px-6 pb-4 pt-6">
                    <DialogTitle>{team ? `${team.name}: team settings` : `Name a team on ${head.title}`}</DialogTitle>
                    <DialogDescription>
                        {team
                            ? `It covers ${head.title} and everyone under it down to the next named team. Its channel is #${team.spaceName}.`
                            : `A team covers ${head.title} and everyone under it, down to the next named team, and has a channel where they work.`}
                    </DialogDescription>
                </DialogHeader>
                <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); submit() }}>
                    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
                        <label className="flex flex-col gap-1 text-sm font-medium text-muted-foreground">
                            Name
                            <Input autoFocus value={name} maxLength={128} placeholder="Team name" className="h-9 text-base font-normal text-foreground" onChange={(e) => setName(e.target.value)} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm font-medium text-muted-foreground">
                            What it is for
                            <Textarea value={purpose} maxLength={1000} rows={2} placeholder="What this team owns, in a line or two" className="text-base font-normal text-foreground" onChange={(e) => setPurpose(e.target.value)} />
                        </label>
                        <fieldset className="flex flex-col gap-2">
                            <legend className="mb-1 text-sm font-medium text-muted-foreground">Channel</legend>
                            {team
                                ? radio('keep', `Keep #${team.spaceName}`, 'Its people, files and tasks stay where they are.')
                                : <>
                                    {radio('own', 'Its own autonomous channel', 'A new space named after the team, run by an agent: its head, when an agent holds it, or one named later in its settings.')}
                                    {radio('regular', 'Its own regular channel', 'A new space named after the team, where agents work when they are asked.')}
                                </>}
                            {radio('share', team ? 'Move to another channel' : 'Share an existing channel', team
                                ? 'Its holders join it there and its manuals are copied; its open tasks stay behind.'
                                : 'Its people work in a space you are in, beside whoever is there already. That space keeps its own settings.')}
                            {sharing && (
                                <div className="ml-6">
                                    <Select value={pick} onValueChange={setPick}>
                                        <SelectTrigger aria-label="Channel to share" className="h-9 w-full text-base"><SelectValue placeholder="Pick a team or a space" /></SelectTrigger>
                                        <SelectContent>
                                            {shareable.teams.length > 0 && <SelectGroup><SelectLabel>Teams</SelectLabel>{shareable.teams.map((t) => <SelectItem key={t.id} value={`team:${t.id}`}>{t.name}{t.spaceName !== t.name ? ` (in #${t.spaceName})` : ''}</SelectItem>)}</SelectGroup>}
                                            {shareable.spaces.length > 0 && <SelectGroup><SelectLabel>Spaces</SelectLabel>{shareable.spaces.map((s) => <SelectItem key={s.id} value={`space:${s.id}`}>#{s.name}</SelectItem>)}</SelectGroup>}
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                        </fieldset>
                        {/* Who can find a channel is asked only of one of its own: a shared one keeps its space's settings, changed in them. */}
                        {((!team && !sharing) || (own && choice === 'keep')) && (
                            <fieldset className="flex flex-col gap-2">
                                <legend className="mb-1 text-sm font-medium text-muted-foreground">Who can find its channel</legend>
                                <label className="flex items-start gap-2 text-base"><input type="radio" name="team-visibility" className="mt-1" checked={visibility === 'open'} onChange={() => setVisibility('open')} /><span>Open<span className="block text-sm text-muted-foreground">Anyone in the team can read it and join, and sees its positions on the chart.</span></span></label>
                                <label className="flex items-start gap-2 text-base"><input type="radio" name="team-visibility" className="mt-1" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>Private<span className="block text-sm text-muted-foreground">Only its members read it, and only they see its positions on the chart.</span></span></label>
                                {own && <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={autonomous} onChange={(e) => setAutonomous(e.target.checked)} />Autonomous</label>}
                            </fieldset>
                        )}
                    </div>
                    <div className="flex shrink-0 flex-col gap-3 border-t border-border px-6 py-4">
                        {problem && <p data-team-problem className="text-sm text-[var(--stream-you-ink)]">{problem}</p>}
                        <DialogFooter className="gap-2">
                            {team && <Button type="button" variant="outline" size="sm" className="mr-auto" onClick={() => onSubmit((d) => unnameTeam(d, team.id))}>Take the name off</Button>}
                            <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={problem !== null}>{team ? 'Save' : 'Name team'}</Button>
                        </DialogFooter>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
