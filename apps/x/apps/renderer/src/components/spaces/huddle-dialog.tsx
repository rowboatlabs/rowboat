import { useMemo, useState } from 'react'
import { Headphones, Loader2, Plus, X as XIcon } from 'lucide-react'
import type { spaces } from '@x/shared'
import { transcriptText, type HuddleExtract, type HuddleLine, type HuddleTask } from '@x/shared/dist/huddle.js'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { isDeparted, memberLabel } from '@/lib/spaces-direct'
import { postHuddle } from '@/lib/huddle-post'
import { buildHuddleBriefing } from '@/lib/huddle-briefing'
import { useVoiceInputAvailable } from '@/hooks/use-voice-available'
import { HuddleCall } from '@/components/spaces/huddle-call'
import { toast } from '@/lib/toast'
import { humanizeModelError } from '@/lib/billing-error'

// Huddles (2026-11-24, docs/huddles.md): the owner picks one of their agents
// in this space and has a voice call with it (phase 2), or pastes a standup
// (phase 1, kept as the fallback); the extractor picks out a summary and
// tasks; the owner edits and approves them, and the hand-off posts a Session
// thread the agent works in.

type Draft = HuddleTask & { key: number; approved: boolean }
type Step = 'setup' | 'call' | 'extracting' | 'review' | 'posting'

export function HuddleDialog({ orgId, selfMemberId, spaceId, members, roots, names, onClose, onPosted }: {
    orgId: string
    selfMemberId: string
    spaceId: string
    members: spaces.Member[]
    /** The stream's roots, for the talker's briefing. */
    roots: readonly spaces.Message[]
    names: ReadonlyMap<string, string>
    onClose: () => void
    onPosted: (rootMessageId: string) => void
}) {
    const agents = useMemo(() => members.filter((m) => m.kind === 'agent' && m.ownerId !== undefined && m.ownerId === selfMemberId && !isDeparted(m)), [members, selfMemberId])
    const [agentId, setAgentId] = useState(agents[0]?.id ?? '')
    const agent = agents.find((a) => a.id === agentId)
    const agentName = agent ? memberLabel(agent) : ''
    const [transcript, setTranscript] = useState('')
    const [step, setStep] = useState<Step>('setup')
    const [summary, setSummary] = useState<HuddleExtract['summary'] | null>(null)
    const [drafts, setDrafts] = useState<Draft[]>([])
    const [newTask, setNewTask] = useState('')
    const [nextKey, setNextKey] = useState(0)
    const voice = useVoiceInputAvailable()
    const [pasting, setPasting] = useState(false)
    const briefing = useMemo(() => (agent ? buildHuddleBriefing({ agent, roots, names }) : ''), [agent, roots, names])

    const extract = async (text = transcript) => {
        if (!agent || !text.trim()) return
        setStep('extracting')
        try {
            const out = await window.ipc.invoke('spaces:extractHuddle', { agentName, transcript: text })
            setSummary(out.summary)
            setDrafts(out.tasks.map((t, i) => ({ ...t, key: i, approved: true })))
            setNextKey(out.tasks.length)
            setStep('review')
        } catch (err) {
            // The gateway refuses with a bare 403 when credits run out (2026-11-25); say so.
            toast(err instanceof Error ? humanizeModelError(err.message) : 'Couldn’t read the standup. Try again.', 'error')
            setStep('setup')
        }
    }

    const hungUp = (lines: HuddleLine[]) => {
        if (!lines.some((l) => l.who === 'you')) {
            setStep('setup')
            return
        }
        const text = transcriptText(agentName, lines)
        setTranscript(text)
        void extract(text)
    }

    const update = (key: number, patch: Partial<Draft>) => setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)))
    const remove = (key: number) => setDrafts((prev) => prev.filter((d) => d.key !== key))
    const addTask = () => {
        const title = newTask.trim()
        if (!title) return
        setDrafts((prev) => [...prev, { key: nextKey, kind: 'pr', title, detail: '', quote: '', asked: true, approved: true }])
        setNextKey((k) => k + 1)
        setNewTask('')
    }

    const approved = drafts.filter((d) => d.approved && d.title.trim())
    const post = async (withTasks: boolean) => {
        if (!agent || !summary) return
        setStep('posting')
        try {
            const tasks = withTasks ? approved.map((d) => ({ kind: d.kind, title: d.title.trim(), detail: d.detail.trim(), quote: d.quote, asked: d.asked })) : []
            const rootId = await postHuddle({ orgId, spaceId, agent: { id: agent.id, name: agentName }, summary, tasks })
            onPosted(rootId)
            onClose()
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t post the huddle', 'error')
            setStep('review')
        }
    }

    const reviewing = step === 'review' || step === 'posting'

    return (
        <Dialog open onOpenChange={(o) => { if (!o && step !== 'posting' && step !== 'call') onClose() }}>
            <DialogContent className={reviewing ? 'sm:max-w-2xl' : 'sm:max-w-lg'}>
                <DialogTitle className="flex items-center gap-2">
                    <Headphones className="size-4" /> {reviewing ? `Tasks ${agentName} picked up` : step === 'call' ? `Huddle with ${agentName}` : 'Huddle'}
                </DialogTitle>

                {step === 'call' && agent && <HuddleCall orgId={orgId} agentId={agent.id} agentName={agentName} briefing={briefing} onHangUp={hungUp} />}

                {!reviewing && step !== 'call' && (
                    <>
                        <DialogDescription>Talk through your standup with your agent. When you hang up it picks out the tasks for you to approve, then works through them in a session thread.</DialogDescription>
                        {agents.length === 0 ? (
                            <p className="text-sm text-muted-foreground">Add one of your agents to this space first.</p>
                        ) : (
                            <div className="flex flex-col gap-3">
                                <label className="flex flex-col gap-1.5 text-sm">
                                    <span className="font-medium">Your agent</span>
                                    <select
                                        value={agentId}
                                        onChange={(e) => setAgentId(e.target.value)}
                                        className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
                                    >
                                        {agents.map((a) => <option key={a.id} value={a.id}>{memberLabel(a)}</option>)}
                                    </select>
                                </label>
                                {voice && !pasting && step !== 'extracting' ? (
                                    <div className="flex items-center justify-between gap-2">
                                        <Button variant="ghost" onClick={() => setPasting(true)}>Paste a transcript instead</Button>
                                        <Button onClick={() => setStep('call')} disabled={!agent}>
                                            <Headphones className="size-4" /> Start huddle with {agentName}
                                        </Button>
                                    </div>
                                ) : (<>
                                {!voice && <p className="text-xs text-muted-foreground">Voice needs a Rowboat sign-in or a Deepgram key. You can paste a standup instead.</p>}
                                <label className="flex flex-col gap-1.5 text-sm">
                                    <span className="font-medium">Standup transcript</span>
                                    <Textarea
                                        value={transcript}
                                        onChange={(e) => setTranscript(e.target.value)}
                                        placeholder="What got done, what's broken, what you want next…"
                                        className="min-h-48"
                                    />
                                </label>
                                <div className="flex justify-end">
                                    <Button onClick={() => void extract()} disabled={!transcript.trim() || step === 'extracting'}>
                                        {step === 'extracting' && <Loader2 className="size-4 animate-spin" />}
                                        {step === 'extracting' ? 'Reading…' : 'Pick up tasks'}
                                    </Button>
                                </div>
                                </>)}
                            </div>
                        )}
                    </>
                )}

                {reviewing && summary && (
                    <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto">
                        <SummaryView summary={summary} />
                        <section aria-label="Tasks" className="flex flex-col gap-2">
                            <DialogDescription>Approve what {agentName} should do. It works through them one at a time.</DialogDescription>
                            {drafts.length === 0 && <p className="text-sm text-muted-foreground">No tasks came out of it. Add one below, or post the summary alone.</p>}
                            {drafts.map((d, i) => (
                                <div key={d.key} className="flex gap-3 rounded-lg border p-3" data-testid="huddle-task">
                                    <input
                                        type="checkbox"
                                        checked={d.approved}
                                        onChange={(e) => update(d.key, { approved: e.target.checked })}
                                        aria-label={`Approve task ${i + 1}`}
                                        className="mt-1.5 size-4"
                                    />
                                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                                        <div className="flex items-center gap-2">
                                            <select
                                                value={d.kind}
                                                onChange={(e) => update(d.key, { kind: e.target.value as HuddleTask['kind'] })}
                                                aria-label={`Task ${i + 1} kind`}
                                                className="h-7 rounded-md border border-input bg-transparent px-1.5 text-xs font-medium"
                                            >
                                                <option value="pr">PR</option>
                                                <option value="issue">Issue</option>
                                            </select>
                                            <input
                                                value={d.title}
                                                onChange={(e) => update(d.key, { title: e.target.value })}
                                                aria-label={`Task ${i + 1} title`}
                                                className="min-w-0 flex-1 bg-transparent text-sm font-semibold outline-none"
                                            />
                                        </div>
                                        <textarea
                                            value={d.detail}
                                            onChange={(e) => update(d.key, { detail: e.target.value })}
                                            aria-label={`Task ${i + 1} detail`}
                                            placeholder="What to do"
                                            rows={2}
                                            className="resize-none bg-transparent text-sm text-muted-foreground outline-none"
                                        />
                                        {d.quote && <p className="text-xs italic text-muted-foreground">“{d.quote}”{d.asked ? ' · you asked for this' : ''}</p>}
                                    </div>
                                    <button type="button" onClick={() => remove(d.key)} aria-label={`Remove task ${i + 1}`} className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent">
                                        <XIcon className="mx-auto size-3.5" />
                                    </button>
                                </div>
                            ))}
                            <div className="flex items-center gap-2 rounded-lg border border-dashed px-3">
                                <Plus className="size-4 text-muted-foreground" />
                                <input
                                    value={newTask}
                                    onChange={(e) => setNewTask(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTask() } }}
                                    placeholder={`Add a task ${agentName} missed`}
                                    aria-label="Add a task"
                                    className="h-10 flex-1 bg-transparent text-sm outline-none"
                                />
                            </div>
                        </section>
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="ghost" onClick={() => setStep('setup')} disabled={step === 'posting'} className="mr-auto">Back</Button>
                            <Button variant="outline" onClick={() => void post(false)} disabled={step === 'posting'}>Post summary only</Button>
                            <Button onClick={() => void post(true)} disabled={step === 'posting' || approved.length === 0}>
                                {step === 'posting' && <Loader2 className="size-4 animate-spin" />}
                                Approve {approved.length} {approved.length === 1 ? 'task' : 'tasks'}
                            </Button>
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    )
}

function SummaryView({ summary }: { summary: HuddleExtract['summary'] }) {
    const parts: Array<[string, string[]]> = [['Done since last time', summary.done], ['Still broken', summary.broken], ['Asked for', summary.asked]]
    const shown = parts.filter(([, lines]) => lines.length > 0)
    if (shown.length === 0) return null
    return (
        <section aria-label="Summary" className="flex flex-col gap-2 rounded-lg bg-muted/50 p-3 text-sm">
            {shown.map(([heading, lines]) => (
                <div key={heading}>
                    <div className="font-medium">{heading}</div>
                    <ul className="list-disc pl-5 text-muted-foreground">
                        {lines.map((l, i) => <li key={i}>{l}</li>)}
                    </ul>
                </div>
            ))}
        </section>
    )
}
