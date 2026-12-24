import { describe, expect, it, vi } from 'vitest';
import { HuddleThread } from './huddle-thread.js';
import type { HuddleSpaces } from './huddle-spaces.js';

// One thread per huddle (2026-12-23, Gagan): the card is posted once, everything replies under it, and it becomes the recap.

function fake(replies: string[] = []) {
    let n = 0;
    const spaces = {
        postMessage: vi.fn(async () => ({ message: { id: `m${++n}` } })),
        editMessage: vi.fn(async () => ({})),
        deleteMessage: vi.fn(async () => ({})),
        listThread: vi.fn(async (_s: string, root: string) => ({ messages: [{ id: root }, ...replies.map((id) => ({ id }))] })),
        openDirect: vi.fn(),
        listInvocations: vi.fn(),
        cancelInvocation: vi.fn(),
    };
    return { spaces, card: new HuddleThread(spaces as unknown as HuddleSpaces, 'S', { id: 'A', name: 'Atlas' }, new Date('2026-12-23T12:00:00Z')) };
}
const recap = { done: ['Merged the login fix'], broken: [], asked: [] };

describe('a huddle’s card', () => {
    it('is posted once, with its title, however many ask for it at once', async () => {
        const { spaces, card } = fake();
        const [a, b] = await Promise.all([card.root(), card.root()]);
        expect(a).toBe('m1');
        expect(b).toBe('m1');
        expect(spaces.postMessage).toHaveBeenCalledTimes(1);
        expect(spaces.postMessage).toHaveBeenCalledWith('S', { body: '**Huddle with Atlas**', session: { title: expect.stringMatching(/^Huddle with Atlas · /), kind: 'huddle' } });
    });

    it('tries again after a post that failed', async () => {
        const { spaces, card } = fake();
        spaces.postMessage.mockRejectedValueOnce(new Error('offline'));
        await expect(card.root()).rejects.toThrow('offline');
        expect(await card.root()).toBe('m1');
    });

    it('becomes the recap at hang-up', async () => {
        const { spaces, card } = fake();
        await card.root();
        expect(await card.finish(recap)).toBe('m1');
        expect(spaces.editMessage).toHaveBeenCalledWith('S', 'm1', expect.stringContaining('Merged the login fix'));
        expect(spaces.postMessage).toHaveBeenCalledTimes(1);
    });

    it('is posted with the recap when the call never needed it, and not at all with nothing to say', async () => {
        const { spaces, card } = fake();
        expect(await card.finish({ done: [], broken: [], asked: [] })).toBeNull();
        expect(spaces.postMessage).not.toHaveBeenCalled();
        expect(await card.finish(recap)).toBe('m1');
        expect(spaces.postMessage).toHaveBeenCalledWith('S', expect.objectContaining({ body: expect.stringContaining('Merged the login fix') }));
    });

    it('is taken down with nothing to recap and nothing under it, and kept with something under it', async () => {
        const empty = fake();
        await empty.card.root();
        expect(await empty.card.finish(null)).toBeNull();
        expect(empty.spaces.deleteMessage).toHaveBeenCalledWith('S', 'm1');
        const used = fake(['q1']);
        await used.card.root();
        expect(await used.card.finish(null)).toBe('m1');
        expect(used.spaces.deleteMessage).not.toHaveBeenCalled();
    });
});
