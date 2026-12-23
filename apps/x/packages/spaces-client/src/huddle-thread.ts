import type { HuddleSummary } from '@x/shared/dist/huddle.js';
import { huddleRootBody, huddleSessionTitle, type HuddleAgent } from './huddle-post.js';
import type { HuddleSpaces } from './huddle-spaces.js';
import { emptyRecap } from './huddle-talker.js';

// One thread per huddle (2026-12-23, Gagan: "we dont want seprate messages in the space, all the qs asked
// should be under a single huddle card"). Until then a call left a root for its first question, one for
// each thread it started, and its recap card as a third. Now the card is posted the first time the call
// needs the Space, with only its title while the call goes on; questions, the work it starts and the
// tasks it makes reply under it; and at hang-up its body becomes the recap. A card the call left
// nothing under, with nothing to recap, is taken down.

export class HuddleThread {
    private posted: Promise<string> | null = null;
    private id: string | null = null;
    private readonly at: Date;

    constructor(private readonly spaces: HuddleSpaces, readonly spaceId: string, private readonly agent: HuddleAgent, at: Date = new Date()) {
        this.at = at;
    }

    /** The card's id, posting it the first time. One that fails is tried again by the next caller. */
    root(): Promise<string> {
        this.posted ??= this.spaces.postMessage(this.spaceId, {
            body: huddleRootBody(this.agent.name, { done: [], broken: [], asked: [] }),
            session: { title: huddleSessionTitle(this.agent.name, this.at) },
        }).then(({ message }) => (this.id = message.id), (err: unknown) => {
            this.posted = null;
            throw err;
        });
        return this.posted;
    }

    /** The card's id if it is posted, without posting it. */
    get rootId(): string | null {
        return this.id;
    }

    /**
     * Hang-up: the card becomes the recap, or is posted with it when the call never needed one. Returns
     * the card's id, or null when there is no card.
     */
    async finish(summary: HuddleSummary | null): Promise<string | null> {
        if (!summary || emptyRecap(summary)) return this.drop();
        const recap = summary;
        const id = await this.posted?.catch(() => null) ?? null;
        if (!id) {
            const { message } = await this.spaces.postMessage(this.spaceId, {
                body: huddleRootBody(this.agent.name, recap),
                session: { title: huddleSessionTitle(this.agent.name, this.at) },
            });
            return (this.id = message.id);
        }
        await this.spaces.editMessage(this.spaceId, id, huddleRootBody(this.agent.name, recap));
        return id;
    }

    /** Nothing to recap: the card stays only with something under it (a reply that can't be read counts). */
    private async drop(): Promise<string | null> {
        const id = await this.posted?.catch(() => null) ?? null;
        if (!id) return null;
        const page = await this.spaces.listThread(this.spaceId, id).catch(() => null);
        if (!page || page.messages.some((m) => m.id !== id)) return id;
        await this.spaces.deleteMessage(this.spaceId, id);
        this.id = null;
        return null;
    }
}
