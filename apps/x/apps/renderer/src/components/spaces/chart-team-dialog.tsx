import { useMemo, useState } from 'react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Checkbox, Input, Radio } from '@/components/kit/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Textarea } from '@/components/kit/textarea'
import {
    moveTeamToChannel, nameTeam, ownsChannel, renameTeam, setTeamChannel, setTeamPurpose, unnameTeam,
    type DraftChart, type DraftPosition, type DraftTeam, type Gesture, type SpaceFacts, type TeamChannel,
} from '@/lib/spaces-chart-draft'
import { useI18n } from '@/i18n'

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
    const { t: tr } = useI18n()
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
    const problem = !name.trim() ? tr('chart.teamNeedsName') : sharing && !channel ? tr('chart.teamNeedsChannel') : null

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
            <Radio name="team-channel" className="mt-1" checked={choice === value} onChange={() => setChoice(value)} />
            <span>{label}<span className="block text-sm text-muted-foreground">{hint}</span></span>
        </label>
    )

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent size="lg" className="flex max-h-[90vh] flex-col gap-0 p-0">
                <DialogHeader className="shrink-0 border-b border-border px-6 pb-4 pt-6">
                    <DialogTitle>{team ? tr('chart.teamSettingsTitle', { name: team.name }) : tr('chart.nameTeamOnTitle', { title: head.title })}</DialogTitle>
                    <DialogDescription>
                        {team
                            ? tr('chart.teamSettingsDesc', { title: head.title, space: team.spaceName })
                            : tr('chart.nameTeamDesc', { title: head.title })}
                    </DialogDescription>
                </DialogHeader>
                <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); submit() }}>
                    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
                        <label className="flex flex-col gap-1 text-sm font-medium text-muted-foreground">
                            {tr('newSpace.nameLabel')}
                            <Input size="lg" autoFocus value={name} maxLength={128} placeholder={tr('chart.teamNamePlaceholder')} onChange={(e) => setName(e.target.value)} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm font-medium text-muted-foreground">
                            {tr('chart.whatItIsFor')}
                            <Textarea value={purpose} maxLength={1000} rows={2} placeholder={tr('chart.purposePlaceholder')} onChange={(e) => setPurpose(e.target.value)} />
                        </label>
                        <fieldset className="flex flex-col gap-2">
                            <legend className="mb-1 text-sm font-medium text-muted-foreground">{tr('newSession.channel')}</legend>
                            {team
                                ? radio('keep', tr('chart.keepChannel', { space: team.spaceName }), tr('chart.keepChannelHint'))
                                : <>
                                    {radio('own', tr('chart.ownAutoChannel'), tr('chart.ownAutoChannelHint'))}
                                    {radio('regular', tr('chart.ownRegularChannel'), tr('chart.ownRegularChannelHint'))}
                                </>}
                            {radio('share', team ? tr('chart.moveToChannel') : tr('chart.shareExistingChannel'), team
                                ? tr('chart.moveToChannelHint')
                                : tr('chart.shareChannelHint'))}
                            {sharing && (
                                <div className="ml-6">
                                    <Select value={pick} onValueChange={setPick}>
                                        <SelectTrigger aria-label={tr('chart.channelToShare')} size="lg" className="w-full"><SelectValue placeholder={tr('chart.pickTeamOrSpace')} /></SelectTrigger>
                                        <SelectContent>
                                            {shareable.teams.length > 0 && <SelectGroup><SelectLabel>{tr('chart.teams')}</SelectLabel>{shareable.teams.map((t) => <SelectItem key={t.id} value={`team:${t.id}`}>{t.name}{t.spaceName !== t.name ? tr('chart.inSpaceParen', { space: t.spaceName }) : ''}</SelectItem>)}</SelectGroup>}
                                            {shareable.spaces.length > 0 && <SelectGroup><SelectLabel>{tr('sidebar.spaces')}</SelectLabel>{shareable.spaces.map((s) => <SelectItem key={s.id} value={`space:${s.id}`}>#{s.name}</SelectItem>)}</SelectGroup>}
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                        </fieldset>
                        {/* Who can find a channel is asked only of one of its own: a shared one keeps its space's settings, changed in them. */}
                        {((!team && !sharing) || (own && choice === 'keep')) && (
                            <fieldset className="flex flex-col gap-2">
                                <legend className="mb-1 text-sm font-medium text-muted-foreground">{tr('chart.whoCanFindChannel')}</legend>
                                <label className="flex items-start gap-2 text-base"><Radio name="team-visibility" className="mt-1" checked={visibility === 'open'} onChange={() => setVisibility('open')} /><span>{tr('chart.visOpenTitle')}<span className="block text-sm text-muted-foreground">{tr('chart.visOpenDesc')}</span></span></label>
                                <label className="flex items-start gap-2 text-base"><Radio name="team-visibility" className="mt-1" checked={visibility === 'private'} onChange={() => setVisibility('private')} /><span>{tr('chart.visPrivateTitle')}<span className="block text-sm text-muted-foreground">{tr('chart.visPrivateDesc')}</span></span></label>
                                {own && <label className="flex items-center gap-2 text-base"><Checkbox checked={autonomous} onChange={(e) => setAutonomous(e.target.checked)} />{tr('agentsChart.autonomous')}</label>}
                            </fieldset>
                        )}
                    </div>
                    <div className="flex shrink-0 flex-col gap-3 border-t border-border px-6 py-4">
                        {problem && <p data-team-problem className="text-sm text-warning">{problem}</p>}
                        <DialogFooter className="gap-2">
                            {team && <Button type="button" variant="outline" size="sm" className="mr-auto" onClick={() => onSubmit((d) => unnameTeam(d, team.id))}>{tr('chart.takeNameOff')}</Button>}
                            <Button type="button" variant="outline" size="sm" onClick={onClose}>{tr('common.cancel')}</Button>
                            <Button type="submit" size="sm" disabled={problem !== null}>{team ? tr('common.save') : tr('chart.nameTeam')}</Button>
                        </DialogFooter>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
