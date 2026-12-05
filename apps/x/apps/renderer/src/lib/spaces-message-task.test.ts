import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { assigneeFromMentions, cutTitle, taskDraftFromMessage, taskSeedFromCommand, tasksByThread, tasksOnRoot, titleFromText } from './spaces-message-task'

// Making a task from a message (2026-12-05, spaces-ux plans/message-to-task.md).

const names = new Map([['gagan', 'Gagan'], ['me', 'Arjun'], ['qa', 'QA Agent']])
const tok = (id: string) => `[@${names.get(id)}](#member:${id})`
const link = 'https://acme.example/s/space-1/m/m1'
const opts = { memberNames: names, selfMemberId: 'me', isMember: (id: string) => names.has(id), link }
const msg = (body: string, mentions: string[] = [], extra: Partial<spaces.Message> = {}) =>
    ({ id: 'm1', body, mentions, ...extra }) as spaces.Message

describe('titleFromText', () => {
    it('takes the first line with words, as plain text', () => {
        expect(titleFromText('\n\n**Images** are _not_ working in [mobile](https://x.y)\nmore')).toBe('Images are not working in mobile')
    })
    it('drops list, heading and quote marks, inline code and images', () => {
        expect(titleFromText('- [ ] fix `parseRemindArgs`')).toBe('fix parseRemindArgs')
        expect(titleFromText('## Release v1.1.1')).toBe('Release v1.1.1')
        expect(titleFromText('> quoted ask')).toBe('quoted ask')
        expect(titleFromText('![shot](https://x/y.png)\nthe app crashes')).toBe('the app crashes')
    })
    it('skips fenced code', () => {
        expect(titleFromText('```\nconst a = 1\n```\nwhy does this throw')).toBe('why does this throw')
    })
    it('is empty for a message with no words (an image alone)', () => {
        expect(titleFromText('![pasted-image.png](https://x/b/abc)')).toBe('')
    })
})

describe('cutTitle', () => {
    it('leaves a short line alone', () => {
        expect(cutTitle('short')).toBe('short')
    })
    it('cuts a long line on a word boundary with an ellipsis', () => {
        const cut = cutTitle('word '.repeat(60).trim())
        expect(cut.length).toBeLessThanOrEqual(120)
        expect(cut.endsWith('word…')).toBe(true)
    })
    it('cuts a line with no spaces hard', () => {
        expect(cutTitle('x'.repeat(300))).toHaveLength(120)
    })
})

describe('assigneeFromMentions', () => {
    it('is the first member mentioned who is not you', () => {
        expect(assigneeFromMentions(['me', 'gagan', 'qa'], 'me', () => true)).toBe('gagan')
    })
    it('is nobody when you only mention yourself, or no one', () => {
        expect(assigneeFromMentions(['me'], 'me', () => true)).toBeUndefined()
        expect(assigneeFromMentions([], 'me', () => true)).toBeUndefined()
    })
    it('skips someone no longer in the space', () => {
        expect(assigneeFromMentions(['gone', 'qa'], 'me', (id) => id !== 'gone')).toBe('qa')
    })
})

describe('taskDraftFromMessage', () => {
    it('fills title, quoted description with names and a link back, assignee and thread', () => {
        const draft = taskDraftFromMessage(msg(`${tok('gagan')} in the new ios app, ppl are not showing up in DMs`, ['gagan']), opts)
        expect(draft.title).toBe('in the new ios app, ppl are not showing up in DMs')
        expect(draft.description).toBe(`> @Gagan in the new ios app, ppl are not showing up in DMs\n\nFrom [this message](${link}).`)
        expect(draft.assignee).toBe('gagan')
        expect(draft.threadRoot).toBe('m1')
    })
    it('starts the title after the mentions that address someone, but keeps ones mid-sentence', () => {
        expect(taskDraftFromMessage(msg(`${tok('gagan')}, ${tok('qa')}: ship the fix`, ['gagan', 'qa']), opts).title).toBe('ship the fix')
        expect(taskDraftFromMessage(msg(`[@here](#here) standup at 4:30`), opts).title).toBe('standup at 4:30')
        expect(taskDraftFromMessage(msg(`pair with ${tok('gagan')} on it`, ['gagan']), opts).title).toBe('pair with @Gagan on it')
        expect(taskDraftFromMessage(msg(tok('gagan'), ['gagan']), opts).title).toBe('@Gagan')
    })
    it('puts a reply\'s task in its thread', () => {
        expect(taskDraftFromMessage(msg('do it', [], { threadRoot: 'root-1' }), opts).threadRoot).toBe('root-1')
    })
    it('leaves the assignee open when you mention only yourself', () => {
        expect(taskDraftFromMessage(msg(`${tok('me')} remember this`, ['me']), opts).assignee).toBeUndefined()
    })
    it('keeps the description within Harbor\'s limit', () => {
        const draft = taskDraftFromMessage(msg('a'.repeat(20_000)), opts)
        expect(draft.description!.length).toBeLessThan(10_000)
    })
    it('still links back from a message with no text', () => {
        const draft = taskDraftFromMessage(msg('![x.png](https://x/b/1)'), opts)
        expect(draft.title).toBe('')
        expect(draft.description).toContain(`From [this message](${link}).`)
    })
})

describe('tasks on a root', () => {
    const task = (id: string, threadRoot?: string) => ({ id, threadRoot, title: id, status: 'open' }) as spaces.Task
    it('groups tasks by the thread they live in', () => {
        const by = tasksByThread([task('t1', 'r1'), task('t2', 'r1'), task('t3', 'r2'), task('t4')])
        expect(by.get('r1')!.map((t) => t.id)).toEqual(['t1', 't2'])
        expect(by.get('r2')!.map((t) => t.id)).toEqual(['t3'])
        expect(by.size).toBe(2)
    })
    it('leaves out the task whose own card the root is', () => {
        const card = task('t1', 'r1')
        expect(tasksOnRoot([card, task('t2', 'r1')], { id: 'r1', task: card }).map((t) => t.id)).toEqual(['t2'])
    })
})

describe('/task', () => {
    it('opens with the words as the title, in the thread when typed in one', () => {
        expect(taskSeedFromCommand('  fix   the build ')).toEqual({ title: 'fix the build' })
        expect(taskSeedFromCommand('fix it', 'root-1')).toEqual({ title: 'fix it', threadRoot: 'root-1' })
    })
    it('opens empty when bare', () => {
        expect(taskSeedFromCommand('')).toEqual({})
        expect(taskSeedFromCommand(' ', 'root-1')).toEqual({ threadRoot: 'root-1' })
    })
    it('keeps a title within Harbor\'s 200', () => {
        expect(taskSeedFromCommand('word '.repeat(80)).title!.length).toBeLessThanOrEqual(200)
    })
})
