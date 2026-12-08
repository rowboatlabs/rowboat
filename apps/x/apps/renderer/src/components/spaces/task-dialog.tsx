import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { nameIn } from '@/components/spaces/task-actions'
import { MemberPicker, TaskRefPicker } from '@/components/spaces/task-pickers'
import type { TaskDraft } from '@/lib/spaces-tasks'

// Opening a task (2026-12-01, "pods, org charts and tasks"; harbor spec §7
// Tasks): what is wanted, what done looks like, who it is for, who checks
// it, when it is wanted by, what larger task it is part of and what it
// waits on. Only the title is needed. Giving it to anyone but yourself is
// what makes Harbor post its card in the space, so the footer says who will
// be told before the person saves, and says nothing when no one will be.

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={htmlFor} className="text-sm font-medium text-muted-foreground">{label}</label>
            {children}
        </div>
    )
}

export function NewTaskDialog({ orgId, spaceLabel, members, selfMemberId, tasks, refs, initial, onClose, onCreate }: {
    orgId: string
    /** "#launch", or the other person's name in a DM. */
    spaceLabel: string
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    /** The space's tasks: what this one can be part of, or wait on. */
    tasks: readonly spaces.Task[]
    refs: readonly spaces.TaskRefInfo[]
    /** Fields the dialog opens with: a task added from another's "part of" names it. */
    initial?: Partial<TaskDraft>
    onClose: () => void
    /** Creates; a throw keeps the dialog open with what was typed. */
    onCreate: (draft: TaskDraft) => Promise<void>
}) {
    const [title, setTitle] = useState(initial?.title ?? '')
    const [description, setDescription] = useState(initial?.description ?? '')
    const [assignee, setAssignee] = useState<string | undefined>(initial?.assignee)
    const [reviewer, setReviewer] = useState<string | undefined>(initial?.reviewer)
    const [due, setDue] = useState(initial?.due ?? '')
    const [parent, setParent] = useState<spaces.TaskRef[]>(initial?.parent ? [initial.parent] : [])
    const [waitsOn, setWaitsOn] = useState<spaces.TaskRef[]>(initial?.waitsOn ?? [])
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const canCreate = title.trim().length > 0 && !busy
    const tell = assignee && assignee !== selfMemberId ? `${nameIn(members, assignee)} will get a message in ${spaceLabel} about this task.` : null

    const submit = async () => {
        if (!canCreate) return
        setBusy(true)
        setError(null)
        const words = description.trim()
        try {
            await onCreate({
                title: title.trim(),
                ...(words ? { description: words } : {}),
                ...(assignee ? { assignee } : {}),
                ...(reviewer ? { reviewer } : {}),
                ...(due ? { due } : {}),
                ...(parent[0] ? { parent: parent[0] } : {}),
                ...(waitsOn.length > 0 ? { waitsOn } : {}),
            })
            onClose()
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not create the task')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>New task</DialogTitle>
                    <DialogDescription className="sr-only">{`Open a task in ${spaceLabel}.`}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3.5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <Input autoFocus aria-label="Title" value={title} maxLength={200} placeholder="What needs doing?" className="h-10 text-base font-medium" onChange={(e) => { setTitle(e.target.value); setError(null) }} />

                    <Field label="Description" htmlFor="new-task-description">
                        <Textarea id="new-task-description" value={description} maxLength={10000} rows={3} placeholder="What does done look like?" className="text-base" onChange={(e) => setDescription(e.target.value)} />
                    </Field>

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                        <Field label="Assignee">
                            <MemberPicker orgId={orgId} members={members} value={assignee} onChange={setAssignee} label="Assignee" placeholder="Unassigned" clearLabel="Unassigned" className="w-full" />
                        </Field>
                        <Field label="Reviewer">
                            <MemberPicker orgId={orgId} members={members} value={reviewer} onChange={setReviewer} label="Reviewer" placeholder="No reviewer" clearLabel="No reviewer" className="w-full" />
                        </Field>
                    </div>

                    <Field label="Due" htmlFor="new-task-due">
                        <Input id="new-task-due" type="date" value={due} className="h-8 w-auto self-start text-base" onChange={(e) => setDue(e.target.value)} />
                    </Field>

                    <Field label="Part of">
                        <TaskRefPicker tasks={tasks} refs={refs} value={parent} onChange={setParent} multiple={false} label="Part of" addLabel="Pick a task" />
                    </Field>
                    <Field label="Waits on">
                        <TaskRefPicker tasks={tasks} refs={refs} value={waitsOn} onChange={setWaitsOn} multiple label="Waits on" addLabel="Add a task" />
                    </Field>

                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    {tell ? <p className="text-sm text-muted-foreground">{tell}</p>
                        : !assignee ? <p className="text-sm text-muted-foreground">With no assignee, any member can take it. No message is posted.</p> : null}

                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
                        <Button type="submit" size="sm" disabled={!canCreate}>
                            {busy && <Loader2 className="size-3.5 animate-spin" />}Create
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
