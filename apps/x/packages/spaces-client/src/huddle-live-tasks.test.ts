import { describe, expect, it } from 'vitest'
import type { HuddleLiveTask, HuddleToolEvent } from '@x/shared/dist/huddle.js'
import { applyTaskEvent } from './huddle-live-tasks.js'

const task = (id: string, title: string): HuddleLiveTask => ({ id, kind: 'pr', title, detail: '', quote: 'do it', asked: true })
const added = (t: HuddleLiveTask): HuddleToolEvent => ({ id: `e-${t.id}`, type: 'task_added', task: t })

describe('applyTaskEvent', () => {
    it('adds, edits and removes', () => {
        let list = applyTaskEvent([], added(task('t1', 'Fix the flicker')))
        list = applyTaskEvent(list, added(task('t2', 'Scroll the settings page')))
        list = applyTaskEvent(list, { id: 'e', type: 'task_edited', taskId: 't2', patch: { kind: 'issue', detail: 'On mobile.' } })
        list = applyTaskEvent(list, { id: 'e', type: 'task_removed', taskId: 't1' })
        expect(list).toEqual([{ ...task('t2', 'Scroll the settings page'), kind: 'issue', detail: 'On mobile.' }])
    })
    it('takes the same work from two overlapping turns once, and keeps ids apart', () => {
        const list = [task('t1', 'Fix the thread pane flicker')]
        expect(applyTaskEvent(list, added(task('t2', 'Fix thread pane flicker')))).toEqual(list)
        expect(applyTaskEvent(list, added(task('t1', 'Add Android icons'))).map((t) => t.id)).toEqual(['t1', 't2'])
    })
    it('leaves the list alone for anything else', () => {
        const list = [task('t1', 'x y z')]
        expect(applyTaskEvent(list, { id: 'e', type: 'lookup', label: 'Searched' })).toEqual(list)
    })
})
