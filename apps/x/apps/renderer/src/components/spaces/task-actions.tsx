import { useState, type ReactNode } from 'react'

import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Textarea } from '@/components/kit/textarea'
import { MemberPicker } from '@/components/spaces/task-pickers'
import { memberLabel } from '@/lib/spaces-direct'
import { changeTask, reopenedStatus, type TaskChange } from '@/lib/spaces-tasks'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { t, useI18n } from '@/i18n'

// The changes to a task that need words (2026-12-01, "pods, org charts and
// tasks"; harbor spec §7 Tasks). Harbor will not block a task without the
// reason, finish one without what came of it, or put one in review with no
// reviewer, and a hand-off carries a note so the thread is the task's
// history in the words of the members who did the work. Each of those is
// one small dialog here, asked wherever the change starts: an action in the
// task view, the status control, or a card dropped on a column. Harbor
// decides; when it refuses, the dialog stays open and shows what it said.

type Task = spaces.Task

export type TaskPromptKind = 'hand_on' | 'block' | 'review' | 'done' | 'send_back' | 'cancel'
export interface TaskPrompt { kind: TaskPromptKind; task: Task }

interface Copy { title: string; about: string; field: string; placeholder: string; required: boolean; confirm: string }

function copyFor(kind: TaskPromptKind, task: Task, selfMemberId: string | undefined): Copy {
    switch (kind) {
        case 'hand_on':
            return { title: t('tasks.handOn'), about: t('tasks.handOnAbout'), field: t('tasks.noteField'), placeholder: t('tasks.handOnPlaceholder'), required: true, confirm: t('tasks.handOn') }
        case 'block':
            return { title: t('tasks.markBlocked'), about: t('tasks.blockAbout'), field: t('tasks.blockField'), placeholder: t('tasks.blockPlaceholder'), required: true, confirm: t('tasks.markBlocked') }
        case 'review':
            return { title: t('tasks.sendForReview'), about: task.reviewer ? t('tasks.reviewAboutHasReviewer') : t('tasks.reviewAboutNoReviewer'), field: t('tasks.noteField'), placeholder: t('tasks.reviewPlaceholder'), required: false, confirm: t('tasks.sendForReview') }
        case 'done':
            return task.reviewer !== undefined && task.reviewer === selfMemberId
                ? { title: t('tasks.approve'), about: t('tasks.approveAbout'), field: t('tasks.whatCameOfIt'), placeholder: t('tasks.donePlaceholder'), required: true, confirm: t('tasks.approve') }
                : { title: t('tasks.markDone'), about: t('tasks.markDoneAbout'), field: t('tasks.whatCameOfIt'), placeholder: t('tasks.donePlaceholder'), required: true, confirm: t('tasks.markDone') }
        case 'send_back':
            return { title: t('tasks.sendBack'), about: t('tasks.sendBackAbout'), field: t('tasks.noteField'), placeholder: t('tasks.sendBackPlaceholder'), required: true, confirm: t('tasks.sendBack') }
        case 'cancel':
            return { title: t('tasks.cancelTask'), about: t('tasks.cancelAbout'), field: t('tasks.noteField'), placeholder: t('tasks.cancelPlaceholder'), required: false, confirm: t('tasks.cancelTask') }
    }
}

export function TaskActionDialog({ orgId, prompt, members, selfMemberId, onClose }: {
    orgId: string
    prompt: TaskPrompt
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    onClose: () => void
}) {
    const { kind, task } = prompt
    const copy = copyFor(kind, task, selfMemberId)
    const [text, setText] = useState('')
    const { t: tr } = useI18n()
    const [member, setMember] = useState<string | undefined>(kind === 'review' ? task.reviewer : undefined)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const words = text.trim()
    const picksMember = kind === 'hand_on' || (kind === 'review' && task.reviewer === undefined)
    const ready = (!copy.required || words.length > 0) && (!picksMember || member !== undefined) && !busy

    const change = (): TaskChange => {
        const note = words ? { note: words } : {}
        switch (kind) {
            case 'hand_on': return { assignee: member!, ...note }
            case 'block': return { status: 'blocked', blocked: words }
            case 'review': return { status: 'in_review', ...(task.reviewer === undefined ? { reviewer: member! } : {}), ...note }
            case 'done': return { status: 'done', result: words }
            case 'send_back': return { status: 'in_progress', ...note }
            case 'cancel': return { status: 'cancelled', ...note }
        }
    }
    const submit = async () => {
        if (!ready) return
        setBusy(true)
        setError(null)
        try {
            await changeTask(orgId, task, change())
            onClose()
        } catch (err) {
            // Harbor's own words: "this task has a reviewer: only they can mark it done".
            setError(err instanceof Error ? err.message : t('tasks.changeFailed'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{copy.title}</DialogTitle>
                    <DialogDescription>{copy.about}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3.5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <p className="truncate rounded-md bg-muted/60 px-2.5 py-1.5 text-sm font-medium">{task.title}</p>
                    {picksMember && (
                        <div className="flex flex-col gap-1">
                            <span className="text-sm font-medium text-muted-foreground">{kind === 'hand_on' ? tr('tasks.handOnTo') : tr('tasks.reviewer')}</span>
                            <MemberPicker orgId={orgId} members={members} value={member} onChange={(id) => { setMember(id); setError(null) }}
                                label={kind === 'hand_on' ? tr('tasks.handOnTo') : tr('tasks.reviewer')} placeholder={tr('tasks.pickMember')} clearLabel={null}
                                {...(kind === 'hand_on' && task.assignee ? { exclude: task.assignee } : {})} className="w-full" />
                        </div>
                    )}
                    <div className="flex flex-col gap-1">
                        <label htmlFor="task-action-text" className="text-sm font-medium text-muted-foreground">{copy.field}</label>
                        <Textarea id="task-action-text" autoFocus={!picksMember} value={text} rows={3} maxLength={kind === 'block' ? 1000 : 4000} placeholder={copy.placeholder}
                            onChange={(e) => { setText(e.target.value); setError(null) }} />
                    </div>
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>{kind === 'cancel' ? tr('tasks.keepTask') : tr('common.cancel')}</Button>
                        <Button type="submit" size="sm" variant={kind === 'cancel' ? 'destructive' : 'default'} disabled={!ready}>
                            {busy && <Spinner size="sm" />}{copy.confirm}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

/**
 * Moving a task to a status, from anywhere: the statuses that need words
 * open their dialog, the rest are written at once. `dialog` is rendered by
 * whoever calls this. `onRefused` gets Harbor's words for a change written
 * at once; without it they are a toast.
 */
export function useTaskMoves({ orgId, members, selfMemberId, onRefused }: {
    orgId: string
    /** Who a task can be handed to or reviewed by: its space's members. A function where the tasks are of several spaces (2026-12-20). */
    members: readonly spaces.Member[] | ((task: Task) => readonly spaces.Member[])
    selfMemberId: string | undefined
    onRefused?: (message: string) => void
}): { moveTo: (task: Task, status: spaces.TaskStatus) => void; ask: (kind: TaskPromptKind, task: Task) => void; write: (task: Task, change: TaskChange) => Promise<boolean>; dialog: ReactNode } {
    const [prompt, setPrompt] = useState<TaskPrompt | null>(null)
    const write = async (task: Task, change: TaskChange): Promise<boolean> => {
        try {
            await changeTask(orgId, task, change)
            return true
        } catch (err) {
            const message = err instanceof Error ? err.message : t('tasks.changeFailed')
            if (onRefused) onRefused(message)
            else toast.error(message)
            return false
        }
    }
    const ask = (kind: TaskPromptKind, task: Task) => setPrompt({ kind, task })
    const moveTo = (task: Task, status: spaces.TaskStatus) => {
        if (status === task.status) return
        if (status === 'blocked') ask('block', task)
        else if (status === 'in_review') ask('review', task)
        else if (status === 'done') ask('done', task)
        else if (status === 'cancelled') ask('cancel', task)
        // Out of review by the reviewer is sending it back, which carries a note.
        else if (task.status === 'in_review' && status === 'in_progress' && task.reviewer === selfMemberId) ask('send_back', task)
        else void write(task, { status })
    }
    return {
        moveTo, ask, write,
        dialog: prompt ? <TaskActionDialog key={`${prompt.kind}/${prompt.task.id}`} orgId={orgId} prompt={prompt} members={typeof members === 'function' ? members(prompt.task) : members} selfMemberId={selfMemberId} onClose={() => setPrompt(null)} /> : null,
    }
}

/** Reopen: either end goes back to work, in progress when a member still has it. */
export const reopenChange = (task: Task): TaskChange => ({ status: reopenedStatus(task) })

/** A member's name for a line of text, from the roster the pane holds. */
export function nameIn(members: readonly spaces.Member[], memberId: string): string {
    const member = members.find((m) => m.id === memberId)
    return member ? memberLabel(member) : memberId
}
